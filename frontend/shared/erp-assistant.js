/**
 * Global ERP AI assistant widget (Stage 4 — Universal Sanitized UI Streaming).
 *
 * Mounts on every portal page, persists chat + open state in sessionStorage,
 * renders every bot message through a single DOMPurify-sanitized `renderMarkdown`
 * pipeline, and batches streaming SSE tokens via `requestAnimationFrame` so
 * live LLM token streams never cause O(n^2) per-token DOM thrashing.
 */
(function () {
  const API =
    window.ERP_API_BASE ||
    window.API ||
    (window.location.protocol.startsWith("http") ? "" : "http://127.0.0.1:8000");
  const LOGIN_URL =
    window.ERP_LOGIN_URL ||
    window.LOGIN_URL ||
    (window.location.protocol.startsWith("http") ? "/signin" : "http://127.0.0.1:8000/signin");
  const FACULTY = window.location.pathname.toLowerCase().includes("/faculty");
  // Separate history so a faculty session does not reuse a student chat.
  const STORAGE_KEY = FACULTY ? "erp_ai_chat_faculty_v1" : "erp_ai_chat_v2";

  const MARKED_CDN = "https://cdn.jsdelivr.net/npm/marked/marked.min.js";
  const DOMPURIFY_CDN =
    "https://cdn.jsdelivr.net/npm/dompurify@3.1.7/dist/purify.min.js";

  const WELCOME_MD = FACULTY
    ? "Hi! I can look up **your courses**, **assignment checks**, **leave**, **payslip**, and **screen guides**, and I can **create assignments** from chat. Try a chip below or type a question."
    : "Hi! I can help with your **courses**, **assignments**, **attendance**, **results**, **fees**, **exam schedule**, and **guided uploads**. Try a quick chip below or type a question.";

  const CHIPS = FACULTY
    ? [
        ["my courses", "My courses"],
        ["pending checks", "Pending checks"],
        ["create an assignment in DSA lab due 27 Nov", "Create DSA lab A1"],
        ["leave balance", "Leave balance"],
        ["where is the teaching plan", "Teaching plan"],
      ]
    : [
        ["list my assignments", "List assignments"],
        ["my attendance", "Attendance"],
        ["exam schedule", "Exam schedule"],
        ["what is my next assignment deadline", "Next deadline"],
        ["upload assignment 1 for DBMS", "Upload DBMS A1"],
      ];
  const SUBTITLE = FACULTY
    ? "Courses · Checks · Leave · Payroll · Guides"
    : "LMS · Academic · Exams · Uploads";
  const PLACEHOLDER = FACULTY
    ? "Ask about courses, checks, leave..."
    : "Ask about courses, attendance, exams...";

  function loadState() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return { open: false, messages: [] };
      const parsed = JSON.parse(raw);
      return {
        open: Boolean(parsed.open),
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      };
    } catch (_) {
      return { open: false, messages: [] };
    }
  }

  function saveState(partial) {
    const current = loadState();
    const next = { ...current, ...partial };
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch (_) {
      /* ignore quota */
    }
    return next;
  }

  function loadScriptOnce(selector, attrName, src) {
    return new Promise((resolve) => {
      const existing = document.querySelector(selector);
      if (existing) {
        if (existing.dataset.erpLoaded === "1" || existing.dataset.erpFailed === "1") {
          resolve();
          return;
        }
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => resolve(), { once: true });
        return;
      }
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.dataset[attrName] = "1";
      script.onload = () => {
        script.dataset.erpLoaded = "1";
        resolve();
      };
      script.onerror = () => {
        script.dataset.erpFailed = "1";
        resolve();
      };
      document.head.appendChild(script);
    });
  }

  function ensureMarkdownDeps(callback) {
    const tasks = [];
    if (!(window.marked && typeof window.marked.parse === "function")) {
      tasks.push(
        loadScriptOnce("script[data-erp-marked]", "erpMarked", MARKED_CDN)
      );
    }
    if (!(window.DOMPurify && typeof window.DOMPurify.sanitize === "function")) {
      tasks.push(
        loadScriptOnce("script[data-erp-dompurify]", "erpDompurify", DOMPURIFY_CDN)
      );
    }
    if (!tasks.length) {
      callback();
      return;
    }
    Promise.all(tasks).then(() => callback());
  }

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function compactMarkdownText(text) {
    return String(text || "")
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function sanitizeHtml(dirtyHtml, fallbackPlainText) {
    if (window.DOMPurify && typeof window.DOMPurify.sanitize === "function") {
      const clean = window.DOMPurify.sanitize(dirtyHtml, {
        USE_PROFILES: { html: true },
        FORBID_TAGS: [
          "script",
          "style",
          "iframe",
          "object",
          "embed",
          "form",
          "input",
          "button",
          "textarea",
          "select",
        ],
        FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "style"],
      });
      // Enforce safe external link targets when links appear in markdown.
      const template = document.createElement("template");
      template.innerHTML = clean;
      template.content.querySelectorAll("a[href]").forEach((anchor) => {
        const href = (anchor.getAttribute("href") || "").trim();
        if (/^javascript:/i.test(href) || /^data:/i.test(href) || /^vbscript:/i.test(href)) {
          anchor.removeAttribute("href");
        } else if (/^https?:\/\//i.test(href)) {
          anchor.setAttribute("target", "_blank");
          anchor.setAttribute("rel", "noopener noreferrer");
        }
      });
      return template.innerHTML;
    }
    // Strict HTML-escaped offline fallback when DOMPurify CDN cannot load:
    // never inject unsanitized `marked.parse(...)` output into innerHTML.
    return escapeHtml(fallbackPlainText).replace(/\n/g, "<br>");
  }

  /**
   * Single universal sanitized markdown formatter for every bot message.
   */
  function renderMarkdown(text) {
    const compact = compactMarkdownText(text);
    if (!compact) return "";
    if (
      window.marked &&
      typeof window.marked.parse === "function" &&
      window.DOMPurify &&
      typeof window.DOMPurify.sanitize === "function"
    ) {
      const rawHtml = window.marked.parse(compact);
      return `<div class="chat-md">${sanitizeHtml(rawHtml, compact)}</div>`;
    }
    return `<div class="chat-md">${escapeHtml(compact).replace(/\n/g, "<br>")}</div>`;
  }

  function formatChatDate(value) {
    try {
      const dt = new Date(value);
      if (Number.isNaN(dt.getTime())) return value || "-";
      return dt.toLocaleString();
    } catch (_) {
      return value || "-";
    }
  }

  function mountShell() {
    if (document.getElementById("chatFab")) return;

    const chipsHtml = CHIPS.map(
      ([prompt, label]) =>
        `<button type="button" class="chat-chip" data-chat="${escapeHtml(prompt)}">${escapeHtml(label)}</button>`
    ).join("");
    const wrap = document.createElement("div");
    wrap.id = "erpAssistantRoot";
    wrap.innerHTML = `
      <button id="chatFab" class="chat-fab" type="button" title="ERP Assistant" aria-label="Open ERP Assistant">
        <span>Ask JU</span>
      </button>
      <section id="chatPanel" class="chat-panel" aria-label="ERP Assistant chat">
        <div id="chatResizeHandle" class="chat-resize-handle" aria-hidden="true"></div>
        <div class="chat-header">
          <div>
            <p class="font-semibold text-sm" style="margin:0;font-weight:600;font-size:14px;color:#1f1f1f;">ERP Assistant</p>
            <p class="text-xs" style="margin:0;font-size:11px;color:#5f6368;">${SUBTITLE}</p>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <button id="chatClear" type="button" class="text-xs" style="font-size:11px;color:#5f6368;background:transparent;border:none;cursor:pointer;" title="Clear chat">Clear</button>
            <button id="chatClose" type="button" class="text-xl leading-none" aria-label="Close chat" style="font-size:20px;line-height:1;color:#3c4043;background:transparent;border:none;cursor:pointer;">×</button>
          </div>
        </div>
        <div id="chatMessages" class="chat-messages"></div>
        <div class="chat-chips" id="chatChips">
          ${chipsHtml}
        </div>
        <form id="chatForm" class="chat-input-row">
          <div class="chat-composer">
            <textarea id="chatInput" rows="1" placeholder="${PLACEHOLDER}" autocomplete="off"></textarea>
            <button id="chatSend" type="submit" class="chat-action-btn" aria-label="Send message">
              <span class="chat-icon chat-icon-send" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M4 12h14"/>
                  <path d="M12 5l7 7-7 7"/>
                </svg>
              </span>
              <span class="chat-icon chat-icon-stop" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8">
                  <circle cx="12" cy="12" r="9"/>
                  <rect x="8.5" y="8.5" width="7" height="7" rx="1" fill="currentColor" stroke="none"/>
                </svg>
              </span>
            </button>
          </div>
        </form>
      </section>
    `;
    document.body.appendChild(wrap);
  }

  function persistMessagesFromDom() {
    const chatMessages = document.getElementById("chatMessages");
    if (!chatMessages) return;
    const messages = [];
    chatMessages.querySelectorAll(".chat-bubble").forEach((bubble) => {
      const role = bubble.classList.contains("user") ? "user" : "bot";
      const meta = bubble.querySelector(".chat-meta");
      // Prefer raw markdown source — innerText strips **bold** / newlines and
      // breaks formatting when chat is restored on another page.
      let text = bubble.dataset.mdSource || "";
      if (!text) {
        const md = bubble.querySelector(".chat-md, .js-md");
        if (md) text = md.innerText || md.textContent || "";
        else text = bubble.innerText || bubble.textContent || "";
      }
      const links = [];
      bubble.querySelectorAll(".chat-view-links .chat-view-link").forEach((a) => {
        const url = a.getAttribute("href") || "";
        const label = a.dataset.label || a.textContent || "";
        if (url.startsWith("/") && !url.startsWith("//")) {
          links.push({ label, url });
        }
      });
      const entry = {
        role,
        text: String(text).trim(),
        title: meta ? meta.textContent : role === "bot" ? "ERP Assistant" : "",
        format: role === "bot" ? "markdown" : "text",
      };
      if (links.length) entry.links = links;
      messages.push(entry);
    });
    saveState({ messages });
  }

  function init() {
    mountShell();

    const chatFab = document.getElementById("chatFab");
    const chatPanel = document.getElementById("chatPanel");
    const chatMessages = document.getElementById("chatMessages");
    const chatForm = document.getElementById("chatForm");
    const chatInput = document.getElementById("chatInput");
    const chatSend = document.getElementById("chatSend");
    let chatBusy = false;
    let activeController = null;
    let stopRequested = false;

    if (window.marked && typeof window.marked.setOptions === "function") {
      window.marked.setOptions({ gfm: true, breaks: true });
    }

    function autosizeInput() {
      chatInput.style.height = "auto";
      chatInput.style.height = `${Math.min(chatInput.scrollHeight, 120)}px`;
      chatSend.classList.toggle("has-text", chatInput.value.trim().length > 0);
    }

    function setSendMode() {
      chatSend.type = "submit";
      chatSend.classList.remove("chat-stop");
      chatSend.disabled = false;
      chatSend.title = "Send";
      chatSend.setAttribute("aria-label", "Send message");
    }

    function setStopMode() {
      chatSend.type = "button";
      chatSend.classList.add("chat-stop");
      chatSend.disabled = false;
      chatSend.title = "Stop";
      chatSend.setAttribute("aria-label", "Stop generating");
    }

    function stopGeneration() {
      if (!chatBusy) return;
      stopRequested = true;
      if (activeController) {
        try {
          activeController.abort();
        } catch (_) {}
      }
    }

    function appendChatBubble(role, html, skipPersist, mdSource) {
      const bubble = document.createElement("div");
      bubble.className = `chat-bubble ${role}`;
      bubble.innerHTML = html;
      if (mdSource != null) {
        bubble.dataset.mdSource = String(mdSource);
      }
      chatMessages.appendChild(bubble);
      chatMessages.scrollTop = chatMessages.scrollHeight;
      if (!skipPersist) persistMessagesFromDom();
      return bubble;
    }

    function restoreMessages(messages) {
      chatMessages.innerHTML = "";
      if (!messages.length) {
        appendChatBubble(
          "bot",
          `<div class="chat-meta">ERP Assistant</div>${renderMarkdown(WELCOME_MD)}`,
          true,
          WELCOME_MD
        );
        saveState({
          messages: [
            {
              role: "bot",
              text: WELCOME_MD,
              title: "ERP Assistant",
              format: "markdown",
            },
          ],
        });
        return;
      }
      messages.forEach((msg) => {
        if (msg.role === "user") {
          appendChatBubble("user", escapeHtml(msg.text), true, msg.text);
        } else {
          const source = msg.text || "";
          const bubble = appendChatBubble(
            "bot",
            `<div class="chat-meta">${escapeHtml(msg.title || "ERP Assistant")}</div>${renderMarkdown(source)}`,
            true,
            source
          );
          bubble.dataset.mdSource = source;
          if (Array.isArray(msg.links) && msg.links.length) {
            renderViewLinks({ type: "view_links", links: msg.links }, bubble);
          }
        }
      });
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    function statusBadge(item) {
      const raw = String(item.status || "pending").toLowerCase();
      const due = item.due_date ? new Date(item.due_date) : null;
      const dueValid = due && !Number.isNaN(due.getTime());
      const now = new Date();
      const oneDayMs = 24 * 60 * 60 * 1000;

      if (raw === "submitted" || raw === "late") {
        return { label: raw, tone: "submitted" };
      }

      if (
        raw === "overdue" ||
        raw === "expired" ||
        (dueValid && due <= now && raw !== "submitted")
      ) {
        return { label: "overdue", tone: "expired" };
      }

      if (dueValid && due - now <= oneDayMs) {
        return { label: "pending", tone: "soon" };
      }
      return { label: "pending", tone: "ok" };
    }

    function renderAssignmentList(assignments) {
      if (!assignments || !assignments.length) return "";
      const items = assignments
        .map((item) => {
          const badge = statusBadge(item);
          const dueDisplay = item.due_date_ist || formatChatDate(item.due_date);
          return `
        <div class="chat-list-item">
          <div><strong>${escapeHtml(item.course_code || "")}</strong> · ${escapeHtml(item.title || "")}</div>
          <div class="chat-list-meta">Due: ${escapeHtml(dueDisplay)} · Status: <span class="status-badge status-${badge.tone}">${escapeHtml(badge.label)}</span></div>
        </div>`;
        })
        .join("");
      return `<div class="chat-list">${items}</div>`;
    }

    function renderCourseList(courses) {
      if (!courses || !courses.length) return "";
      const items = courses
        .map(
          (item) => `
        <div class="chat-list-item">
          <div><strong>${escapeHtml(item.course_code || "")}</strong> · ${escapeHtml(item.course_name || "")}</div>
          <div class="text-gray-500">Teacher: ${escapeHtml(item.teacher || "N/A")}</div>
        </div>`
        )
        .join("");
      return `<div class="chat-list">${items}</div>`;
    }

    function openImageModal(imageUrl, title) {
      let modal = document.getElementById("erpChatImageModal");
      if (!modal) {
        modal = document.createElement("div");
        modal.id = "erpChatImageModal";
        modal.className = "chat-image-modal hidden";
        modal.innerHTML = `
          <div class="chat-image-modal-card" role="dialog" aria-modal="true">
            <div class="chat-image-modal-head">
              <span class="chat-image-modal-title"></span>
              <button type="button" class="chat-image-modal-close" aria-label="Close">×</button>
            </div>
            <div class="chat-image-modal-body">
              <img class="chat-image-modal-img" alt="Class Timetable" />
            </div>
          </div>
        `;
        document.body.appendChild(modal);
        const close = () => modal.classList.add("hidden");
        modal.querySelector(".chat-image-modal-close").addEventListener("click", close);
        modal.addEventListener("click", (e) => {
          if (e.target === modal) close();
        });
        document.addEventListener("keydown", (e) => {
          if (e.key === "Escape" && !modal.classList.contains("hidden")) close();
        });
      }
      modal.querySelector(".chat-image-modal-title").textContent = title || "Class Timetable";
      modal.querySelector(".chat-image-modal-img").src = imageUrl;
      modal.classList.remove("hidden");
    }

    function renderViewLinks(action, hostBubble) {
      if (!action || action.type !== "view_links" || !Array.isArray(action.links)) return;
      if (hostBubble.querySelector(".chat-view-links")) return;

      const validLinks = action.links.filter(
        (link) =>
          link &&
          typeof link.url === "string" &&
          link.url.startsWith("/") &&
          !link.url.startsWith("//")
      );
      if (!validLinks.length) return;

      const row = document.createElement("div");
      row.className = "chat-view-links";
      for (const link of validLinks) {
        const a = document.createElement("a");
        a.className = "chat-view-link";
        a.href = link.url;
        const label = typeof link.label === "string" && link.label.trim() ? link.label.trim() : "View";
        a.dataset.label = label;
        a.textContent = label;
        const icon = document.createElement("img");
        icon.className = "chat-view-link-icon";
        icon.src = "/assests/hyperlinkimg.png";
        icon.alt = "";
        icon.setAttribute("aria-hidden", "true");
        a.appendChild(icon);
        if (link.url.startsWith("/api/timetable/image") || /\.(png|jpe?g|webp)(\?|$)/i.test(link.url)) {
          a.addEventListener("click", (e) => {
            e.preventDefault();
            openImageModal(link.url, label);
          });
        }
        row.appendChild(a);
      }
      hostBubble.appendChild(row);
    }

    function renderUploadAction(action, hostBubble) {
      if (!action || action.type !== "upload_confirmation" || !action.assignment) return;
      if (hostBubble.querySelector(".chat-upload-box")) return;
      const assignment = action.assignment;
      const dueText = assignment.due_date_ist
        ? `<div class="text-xs text-gray-500 mt-0.5">Due: ${escapeHtml(assignment.due_date_ist)}</div>`
        : "";
      const box = document.createElement("div");
      box.className = "chat-upload-box";
      box.innerHTML = `
        <div><strong>Upload ready</strong></div>
        <div class="text-xs text-gray-600 mt-1">${escapeHtml(assignment.course_code)} · ${escapeHtml(assignment.title)}</div>
        ${dueText}
        <input type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" />
        <button type="button">Confirm upload</button>
        <div class="chat-status"></div>
      `;
      const fileInput = box.querySelector('input[type="file"]');
      const uploadBtn = box.querySelector("button");
      const status = box.querySelector(".chat-status");

      uploadBtn.addEventListener("click", async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) {
          status.textContent = "Choose a PDF or DOCX file first.";
          status.style.color = "#b91c1c";
          return;
        }
        const ext = file.name.toLowerCase().slice(file.name.lastIndexOf("."));
        if (![".pdf", ".docx"].includes(ext)) {
          status.textContent = "Only PDF and DOCX files are allowed.";
          status.style.color = "#b91c1c";
          return;
        }
        if (file.size > 3 * 1024 * 1024) {
          status.textContent = "File exceeds the 3 MB limit.";
          status.style.color = "#b91c1c";
          return;
        }
        uploadBtn.disabled = true;
        status.textContent = "Uploading...";
        status.style.color = "#64748b";
        try {
          const formData = new FormData();
          formData.append("file", file);
          const response = await fetch(
            `${API}/api/assignments/${encodeURIComponent(assignment.id)}/upload`,
            { method: "POST", body: formData, credentials: "include" }
          );
          if (response.status === 401) {
            window.location.href = LOGIN_URL;
            return;
          }
          const data = await response.json();
          if (!response.ok) throw new Error(data.detail || "Upload failed.");
          status.textContent = data.message || "Upload successful.";
          status.style.color = "#15803d";
          fileInput.value = "";
        } catch (error) {
          status.textContent = error.message || "Upload failed.";
          status.style.color = "#b91c1c";
        } finally {
          uploadBtn.disabled = false;
        }
      });

      hostBubble.appendChild(box);
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    function createStreamingBotBubble() {
      // Keep markup compact — whitespace between tags becomes blank lines with pre-wrap.
      const bubble = appendChatBubble(
        "bot",
        `<div class="chat-meta">ERP Assistant</div><div class="js-typing"><div class="typing-indicator" aria-label="Assistant is typing"><span></span><span></span><span></span></div></div><div class="js-md" style="display:none;"></div><div class="js-extra"></div>`,
        true
      );
      return {
        bubble,
        metaEl: bubble.querySelector(".chat-meta"),
        typingEl: bubble.querySelector(".js-typing"),
        mdEl: bubble.querySelector(".js-md"),
        extraEl: bubble.querySelector(".js-extra"),
        rawText: "",
        started: false,
        streaming: true,
        intents: [],
        kind: "help",
        rafScheduled: false,
        rafId: null,
      };
    }

    function applyStreamMarkdown(state) {
      state.mdEl.style.display = "block";
      state.mdEl.innerHTML = renderMarkdown(state.rawText);
      state.bubble.dataset.mdSource = state.rawText;
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    function flushStreamMarkdown(state) {
      if (state.rafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(state.rafId);
      }
      state.rafId = null;
      state.rafScheduled = false;
      if (state.started || state.rawText) {
        applyStreamMarkdown(state);
      }
    }

    function scheduleStreamRender(state) {
      if (state.rafScheduled) return;
      state.rafScheduled = true;
      if (typeof window.requestAnimationFrame === "function") {
        state.rafId = window.requestAnimationFrame(() => {
          state.rafScheduled = false;
          state.rafId = null;
          applyStreamMarkdown(state);
        });
      } else {
        state.rafScheduled = false;
        applyStreamMarkdown(state);
      }
    }

    function appendStreamToken(state, token) {
      if (!token) return;
      if (!state.started && !String(token).trim()) return;
      if (!state.started) {
        state.started = true;
        if (state.typingEl) {
          state.typingEl.remove();
          state.typingEl = null;
        }
      }
      state.rawText += token;
      state.bubble.dataset.mdSource = state.rawText;
      // Non-streamed static replies arrive in a single chunk and can paint immediately;
      // live token streams coalesce paints via requestAnimationFrame (1 paint per frame).
      if (state.streaming === false) {
        flushStreamMarkdown(state);
      } else {
        scheduleStreamRender(state);
      }
    }

    function handleSseFrame(eventName, rawData, state) {
      let payload = {};
      try {
        payload = rawData ? JSON.parse(rawData) : {};
      } catch (_) {
        payload = { text: rawData };
      }

      if (eventName === "meta") {
        if (payload.title) state.metaEl.textContent = payload.title;
        if (payload.kind) {
          state.kind = payload.kind;
          state.bubble.dataset.kind = payload.kind;
        }
        if (Array.isArray(payload.intents)) {
          state.intents = payload.intents;
          state.bubble.dataset.intents = payload.intents.join(",");
        }
        if (typeof payload.streaming === "boolean") {
          state.streaming = payload.streaming;
        }
      } else if (eventName === "token") {
        appendStreamToken(state, payload.text || "");
      } else if (eventName === "assignments") {
        state.extraEl.insertAdjacentHTML("beforeend", renderAssignmentList(payload));
        chatMessages.scrollTop = chatMessages.scrollHeight;
      } else if (eventName === "courses") {
        state.extraEl.insertAdjacentHTML("beforeend", renderCourseList(payload));
        chatMessages.scrollTop = chatMessages.scrollHeight;
      } else if (eventName === "action") {
        flushStreamMarkdown(state);
        renderUploadAction(payload, state.bubble);
        renderViewLinks(payload, state.bubble);
        chatMessages.scrollTop = chatMessages.scrollHeight;
      } else if (eventName === "error") {
        appendStreamToken(state, payload.detail || "Assistant stream error.");
        flushStreamMarkdown(state);
      } else if (eventName === "done") {
        flushStreamMarkdown(state);
      }
    }

    async function consumeSseResponse(response, state) {
      if (!response.body) throw new Error("Streaming is not supported in this browser.");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let eventName = "message";
      let dataLines = [];

      const dispatchPending = () => {
        if (!dataLines.length && eventName === "message") return;
        const joined = dataLines.join("\n");
        if (joined || eventName === "done") {
          handleSseFrame(eventName, joined, state);
        }
        eventName = "message";
        dataLines = [];
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const rawLine of lines) {
          const line = rawLine.replace(/\r$/, "");
          if (!line) {
            dispatchPending();
            continue;
          }
          if (line.startsWith(":")) continue;
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim() || "message";
            continue;
          }
          if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }

      if (buffer.trim()) {
        const trailing = buffer.replace(/\r$/, "");
        if (trailing.startsWith("event:")) {
          eventName = trailing.slice(6).trim() || "message";
        } else if (trailing.startsWith("data:")) {
          dataLines.push(trailing.slice(5).trimStart());
        }
      }
      dispatchPending();
      flushStreamMarkdown(state);
    }

    async function sendChatMessage(rawText) {
      const text = (rawText || "").trim();
      if (!text || chatBusy) return;
      chatBusy = true;
      stopRequested = false;
      activeController = new AbortController();
      setStopMode();
      appendChatBubble("user", escapeHtml(text), false, text);
      chatInput.value = "";
      autosizeInput();

      const state = createStreamingBotBubble();

      try {
        const response = await fetch(`${API}/api/assistant/chat/stream`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: text }),
          signal: activeController.signal,
        });
        if (response.status === 401) {
          window.location.href = LOGIN_URL;
          return;
        }
        if (!response.ok) {
          let detail = "Assistant request failed.";
          try {
            const err = await response.json();
            detail = err.detail || detail;
          } catch (_) {}
          throw new Error(detail);
        }

        await consumeSseResponse(response, state);

        if (stopRequested) {
          flushStreamMarkdown(state);
          if (state.typingEl) {
            state.typingEl.remove();
            state.typingEl = null;
          }
          if (!state.started) {
            state.rawText = "Generation stopped.";
            flushStreamMarkdown(state);
          } else if (!state.bubble.querySelector(".chat-stopped")) {
            const note = document.createElement("div");
            note.className = "chat-stopped";
            note.textContent = "Generation stopped.";
            state.bubble.appendChild(note);
          }
        } else if (!state.started) {
          if (state.typingEl) {
            state.typingEl.remove();
            state.typingEl = null;
          }
          state.rawText = "No response received. Please try again.";
          flushStreamMarkdown(state);
        }
      } catch (error) {
        flushStreamMarkdown(state);
        if (state.typingEl) {
          state.typingEl.remove();
          state.typingEl = null;
        }
        const aborted =
          stopRequested ||
          error.name === "AbortError" ||
          /aborted/i.test(String(error.message || ""));
        if (aborted) {
          if (!state.started) {
            state.rawText = "Generation stopped.";
            flushStreamMarkdown(state);
          } else if (!state.bubble.querySelector(".chat-stopped")) {
            const note = document.createElement("div");
            note.className = "chat-stopped";
            note.textContent = "Generation stopped.";
            state.bubble.appendChild(note);
          }
        } else {
          state.rawText = error.message || "Could not reach the assistant.";
          flushStreamMarkdown(state);
        }
      } finally {
        flushStreamMarkdown(state);
        persistMessagesFromDom();
        chatBusy = false;
        stopRequested = false;
        activeController = null;
        setSendMode();
        chatInput.focus();
      }
    }

    function openChat() {
      chatPanel.classList.add("open");
      document.body.classList.add("erp-chat-open");
      saveState({ open: true });
      chatInput.focus();
    }

    chatFab.classList.add("fab-glow");
    setTimeout(() => {
      chatFab.classList.remove("fab-glow");
    }, 15000);

    function closeChat() {
      chatPanel.classList.remove("open");
      document.body.classList.remove("erp-chat-open");
      document.documentElement.style.removeProperty("--erp-chat-width");
      saveState({ open: false });
    }

    const resizeHandle = document.getElementById("chatResizeHandle");
    if (resizeHandle) {
      let resizing = false;
      const onMove = (e) => {
        if (!resizing) return;
        const viewportW = document.documentElement.clientWidth || window.innerWidth;
        const maxW = Math.max(360, Math.floor(viewportW * 0.65));
        const nextW = Math.min(maxW, Math.max(320, Math.round(viewportW - e.clientX - 10)));
        document.documentElement.style.setProperty("--erp-chat-width", `${nextW}px`);
      };
      const stopResize = () => {
        if (!resizing) return;
        resizing = false;
        document.body.classList.remove("erp-chat-resizing");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", stopResize);
        window.removeEventListener("pointercancel", stopResize);
      };
      resizeHandle.addEventListener("pointerdown", (e) => {
        if (window.innerWidth <= 768) return;
        resizing = true;
        document.body.classList.add("erp-chat-resizing");
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", stopResize);
        window.addEventListener("pointercancel", stopResize);
        e.preventDefault();
      });
    }

    chatFab.addEventListener("click", () => {
      if (chatPanel.classList.contains("open")) closeChat();
      else openChat();
    });
    document.getElementById("chatClose").addEventListener("click", closeChat);
    document.getElementById("chatClear").addEventListener("click", () => {
      if (chatBusy) stopGeneration();
      saveState({ messages: [] });
      restoreMessages([]);
    });
    chatForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (chatBusy) return;
      sendChatMessage(chatInput.value);
    });
    chatSend.addEventListener("click", (event) => {
      if (!chatBusy) return;
      event.preventDefault();
      stopGeneration();
    });
    chatInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      if (event.shiftKey) {
        // Allow newline in textarea
        return;
      }
      event.preventDefault();
      if (chatBusy) return;
      sendChatMessage(chatInput.value);
    });
    chatInput.addEventListener("input", autosizeInput);
    document.querySelectorAll("#chatChips .chat-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        if (chatBusy) return;
        sendChatMessage(chip.dataset.chat);
      });
    });
    setSendMode();
    autosizeInput();

    const state = loadState();
    restoreMessages(state.messages);
    if (state.open) openChat();

    window.ERPAssistant = {
      open: openChat,
      close: closeChat,
      renderMarkdown,
      clear() {
        saveState({ messages: [], open: false });
        restoreMessages([]);
        closeChat();
      },
    };
  }

  function boot() {
    try {
      // Drop v1 cache (plain innerText) so old broken history is not restored.
      sessionStorage.removeItem("erp_ai_chat_v1");
    } catch (_) {}
    ensureMarkdownDeps(() => {
      if (window.marked && typeof window.marked.setOptions === "function") {
        window.marked.setOptions({ gfm: true, breaks: true });
      }
      init();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
