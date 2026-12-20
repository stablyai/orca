-- Environments, connections and the vault live only in the host's own database; nothing here syncs.
CREATE TABLE environments (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  access text NOT NULL CHECK (access IN ('read-write', 'read-only', 'approval-writes')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A null owner is the org's connection; a member's own one overrides it.
CREATE TABLE connections (
  id text PRIMARY KEY,
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('whop', 'hubspot', 'db', 'notion', 'github')),
  owner_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX connections_scope ON connections (environment_id, kind, coalesce(owner_id, ''));

-- The key is held by the host (keychain or env), never in this database.
CREATE TABLE vault_secrets (
  id text PRIMARY KEY,
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
  connection_id text REFERENCES connections (id) ON DELETE CASCADE,
  owner_id text,
  name text NOT NULL,
  ciphertext bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX vault_secrets_scope ON vault_secrets (environment_id, name, coalesce(owner_id, ''));

CREATE TABLE phase_environments (
  step_name text PRIMARY KEY,
  environment_id text NOT NULL REFERENCES environments (id) ON DELETE CASCADE
);

-- Names, not ids: the record outlives a deleted environment, and holds no secret values.
CREATE TABLE run_environments (
  ticket_id text NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
  claim_number integer NOT NULL,
  step_index integer NOT NULL,
  environment text NOT NULL,
  access text NOT NULL,
  connections jsonb NOT NULL,
  secret_names text[] NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ticket_id, claim_number, step_index)
);
