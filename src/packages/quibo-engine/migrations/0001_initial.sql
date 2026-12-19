CREATE TABLE members (
  id text PRIMARY KEY,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer', 'cloud-runner')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  id text PRIMARY KEY,
  name text NOT NULL,
  repo text,
  folder text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workflows (
  name text PRIMARY KEY,
  steps jsonb NOT NULL DEFAULT '[]',
  runner jsonb NOT NULL DEFAULT '{"kind":"local-only"}',
  required_secrets text[] NOT NULL DEFAULT '{}'
);

CREATE TABLE tickets (
  id text PRIMARY KEY,
  number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  project_id text NOT NULL REFERENCES projects,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN
    ('open', 'waiting', 'needs-approval', 'needs-owner', 'running', 'stopping', 'done', 'cancelled')),
  priority integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  workflow_name text REFERENCES workflows,
  reason text,
  -- Outlives the claim row so claim numbers only go up.
  claim_number bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE messages (
  id text PRIMARY KEY,
  ticket_id text NOT NULL REFERENCES tickets,
  author_id text REFERENCES members,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_by_ticket ON messages (ticket_id, created_at);

CREATE TABLE events (
  id text PRIMARY KEY,
  sequence bigint NOT NULL UNIQUE,
  ticket_id text REFERENCES tickets,
  author jsonb NOT NULL,
  type text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_by_ticket ON events (ticket_id, sequence);

CREATE TABLE event_counter (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  last_sequence bigint NOT NULL
);
INSERT INTO event_counter (last_sequence) VALUES (0);

-- A sequence would let a later number commit first and readers would skip the earlier one.
-- The row lock lasts until commit, so write the event last in a transaction to avoid deadlocks.
CREATE FUNCTION number_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE event_counter SET last_sequence = last_sequence + 1 RETURNING last_sequence INTO NEW.sequence;
  RETURN NEW;
END $$;
CREATE TRIGGER events_number BEFORE INSERT ON events FOR EACH ROW EXECUTE FUNCTION number_event();

CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON events
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
CREATE TRIGGER messages_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON messages
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();

CREATE TABLE machines (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES members,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('computer', 'cloud')),
  run_agents boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  version text,
  secret_names text[] NOT NULL DEFAULT '{}',
  blocked_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE machine_tokens (
  machine_id text PRIMARY KEY REFERENCES machines,
  token_hash text NOT NULL UNIQUE,
  issued_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE claims (
  ticket_id text PRIMARY KEY REFERENCES tickets,
  machine_id text NOT NULL REFERENCES machines,
  lease_id text NOT NULL,
  claim_number bigint NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE ticket_overrides (
  ticket_id text PRIMARY KEY REFERENCES tickets,
  runner jsonb NOT NULL,
  set_by text REFERENCES members,
  set_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE approvals (
  id text PRIMARY KEY,
  ticket_id text NOT NULL REFERENCES tickets,
  step text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decision text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'approved', 'rejected')),
  decided_by text REFERENCES members,
  decided_at timestamptz
);
CREATE UNIQUE INDEX approvals_one_pending ON approvals (ticket_id, step) WHERE decision = 'pending';

CREATE TABLE machine_allowances (
  ticket_id text PRIMARY KEY REFERENCES tickets,
  machine_id text NOT NULL REFERENCES machines,
  allowed_by text REFERENCES members,
  allowed_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);

-- "spent" is always summed from spend, never stored.
CREATE TABLE budgets (
  scope_kind text NOT NULL CHECK (scope_kind IN ('ticket', 'machine', 'project', 'global')),
  scope_id text,
  tiers jsonb NOT NULL DEFAULT '[]',
  limit_amount numeric NOT NULL,
  UNIQUE NULLS NOT DISTINCT (scope_kind, scope_id)
);

CREATE TABLE spend (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id text NOT NULL REFERENCES tickets,
  machine_id text NOT NULL REFERENCES machines,
  amount numeric NOT NULL CHECK (amount >= 0),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX spend_by_ticket ON spend (ticket_id);
CREATE INDEX spend_by_machine ON spend (machine_id);
