"""Single source of truth for grounded ERP subpage deep-link buttons."""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import quote

from .schemas import TurnSideEffects, ViewLink


@dataclass(frozen=True)
class SubpageEntry:
    """Registered ERP subpage target."""

    role: str  # "student" | "teacher"
    label: str
    url_template: str


SUBPAGE_REGISTRY: dict[str, SubpageEntry] = {
    # Student LMS
    "student.lms.courses": SubpageEntry(
        role="student",
        label="View My Courses",
        url_template="/LMS/transaction.html",
    ),
    "student.lms.assignments": SubpageEntry(
        role="student",
        label="View Assignments",
        url_template="/LMS/transaction.html",
    ),
    "student.lms.course_assignments": SubpageEntry(
        role="student",
        label="View Course Assignments",
        url_template="/LMS/view.html?course={course_code}",
    ),
    # Student Academic & Payments
    "student.academic.profile": SubpageEntry(
        role="student",
        label="View Student Profile",
        url_template="/Academic/student-detail.html",
    ),
    "student.academic.attendance": SubpageEntry(
        role="student",
        label="View Attendance",
        url_template="/Academic/student-detail.html?tab=attendance",
    ),
    "student.academic.results": SubpageEntry(
        role="student",
        label="View Results",
        url_template="/Academic/student-detail.html?tab=results",
    ),
    "student.academic.fees": SubpageEntry(
        role="student",
        label="View Fees & Payments",
        url_template="/PayOnline/payment.html",
    ),
    "student.academic.timetable": SubpageEntry(
        role="student",
        label="View Class Timetable",
        url_template="/api/timetable/image",
    ),
    # Student Examination
    "student.exam.timetable": SubpageEntry(
        role="student",
        label="View Exam Timetable",
        url_template="/Examination/examination.html?view=timetable",
    ),
    "student.exam.admit_card": SubpageEntry(
        role="student",
        label="View Admit Card",
        url_template="/Examination/examination.html?view=admit-card",
    ),
    "student.exam.backlog": SubpageEntry(
        role="student",
        label="View Backlog Courses",
        url_template="/Examination/examination.html?view=backlog",
    ),
    # Faculty LMS
    "faculty.lms.courses": SubpageEntry(
        role="teacher",
        label="View My Courses",
        url_template="/faculty/LMS/select-course.html",
    ),
    "faculty.lms.check_assignment": SubpageEntry(
        role="teacher",
        label="Review Submissions",
        url_template="/faculty/LMS/check-assignment.html",
    ),
    "faculty.lms.check_assignment_detail": SubpageEntry(
        role="teacher",
        label="Review Assignment",
        url_template="/faculty/LMS/check-assignment.html?assignment={assignment_id}",
    ),
    "faculty.lms.create_assignment": SubpageEntry(
        role="teacher",
        label="Create Assignment",
        url_template="/faculty/LMS/create-assignment.html",
    ),
    # Faculty Establishment & Payroll
    "faculty.hr.leave": SubpageEntry(
        role="teacher",
        label="View Leave Card",
        url_template="/faculty/Establishment/leave-card.html",
    ),
    "faculty.hr.payslip": SubpageEntry(
        role="teacher",
        label="View Payslip",
        url_template="/faculty/Payroll/employee-payslip.html",
    ),
    # Faculty Academic & Examination
    "faculty.academic.attendance": SubpageEntry(
        role="teacher",
        label="Mark Attendance",
        url_template="/faculty/Academic/attendance.html",
    ),
    "faculty.academic.timetable": SubpageEntry(
        role="teacher",
        label="View Class Timetable",
        url_template="/api/timetable/image",
    ),
    "faculty.academic.attendance_register": SubpageEntry(
        role="teacher",
        label="View Attendance Register",
        url_template="/faculty/Academic/attendance-register.html",
    ),
    "faculty.academic.teaching_plan": SubpageEntry(
        role="teacher",
        label="View Teaching Plan",
        url_template="/faculty/Academic/teaching-plan.html",
    ),
    "faculty.academic.extra_class": SubpageEntry(
        role="teacher",
        label="View Extra Classes",
        url_template="/faculty/Academic/extra-class.html",
    ),
    "faculty.exam.mark_entry": SubpageEntry(
        role="teacher",
        label="Open Mark Entry",
        url_template="/faculty/Examination/mark-entry.html",
    ),
    "faculty.obe.portal": SubpageEntry(
        role="teacher",
        label="Open OBE Portal",
        url_template="/faculty/OBE/portal.html",
    ),
}


def emit_view_link(
    side_effects: TurnSideEffects | None,
    page_id: str,
    *,
    role: str,
    label_override: str | None = None,
    **params: str,
) -> ViewLink | None:
    """Resolve a registered subpage link and append it to ``side_effects.links``."""
    if side_effects is None:
        return None
    entry = SUBPAGE_REGISTRY.get(page_id)
    if entry is None or entry.role != role:
        return None

    encoded = {k: quote(str(v), safe="") for k, v in params.items() if v is not None}
    try:
        url = entry.url_template.format(**encoded)
    except KeyError:
        return None

    label = (label_override or entry.label).strip() or entry.label
    if any(existing.url == url for existing in side_effects.links):
        return None

    link = ViewLink(label=label, url=url)
    side_effects.links.append(link)
    return link
