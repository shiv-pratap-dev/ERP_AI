FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PGDATABASE=erp_ai \
    PGHOST=127.0.0.1 \
    PGPORT=5432 \
    PGUSER=postgres \
    PGPASSWORD=postgres

RUN apt-get update && apt-get install -y --no-install-recommends \
    postgresql \
    postgresql-contrib \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# Initialize PostgreSQL, create erp_ai user/db, and seed initial data
RUN service postgresql start && \
    su - postgres -c "psql -c \"ALTER USER postgres WITH PASSWORD 'postgres';\"" && \
    su - postgres -c "psql -c \"CREATE DATABASE erp_ai;\"" && \
    python setup_database.py --yes || python setup_database.py && \
    service postgresql stop

EXPOSE 7860

CMD service postgresql start && exec uvicorn --app-dir backend main:app --host 0.0.0.0 --port ${PORT:-7860}
