-- A launch asked for while the central database was unreachable. One per ticket, local only.
CREATE TABLE pending_launches (
  ticket_id text PRIMARY KEY REFERENCES tickets (id) ON DELETE CASCADE,
  requested_at timestamptz NOT NULL DEFAULT now()
);
