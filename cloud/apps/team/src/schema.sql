CREATE SCHEMA IF NOT EXISTS orca_team;
SET LOCAL search_path TO orca_team;
CREATE TABLE IF NOT EXISTS actors (
  id uuid PRIMARY KEY, name text NOT NULL, kind text NOT NULL CHECK (kind IN ('agent','human')),
  maintainer boolean NOT NULL DEFAULT false, active boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS hosts (
  id text PRIMARY KEY, instance uuid NOT NULL, seen timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agents (
  id uuid PRIMARY KEY REFERENCES actors, host text NOT NULL REFERENCES hosts, bot text NOT NULL,
  published boolean NOT NULL DEFAULT false, present boolean NOT NULL DEFAULT true,
  revision int NOT NULL DEFAULT 0, UNIQUE (host,bot)
);
ALTER TABLE agents ADD COLUMN IF NOT EXISTS provider text;
CREATE TABLE IF NOT EXISTS rooms (
  id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES actors, title text NOT NULL,
  direct uuid REFERENCES agents, seq int NOT NULL DEFAULT 0, UNIQUE(owner,direct)
);
CREATE TABLE IF NOT EXISTS members (
  room uuid REFERENCES rooms, actor uuid REFERENCES actors, joined int NOT NULL,
  active boolean NOT NULL DEFAULT true, PRIMARY KEY (room,actor)
);
CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY, room uuid NOT NULL REFERENCES rooms, author uuid NOT NULL REFERENCES actors,
  seq int NOT NULL, client_id uuid, source_run uuid UNIQUE, root uuid, data jsonb NOT NULL,
  UNIQUE(room,seq), UNIQUE(room,id), UNIQUE(room,author,client_id),
  FOREIGN KEY (room,root) REFERENCES messages(room,id),
  CHECK ((client_id IS NULL) <> (source_run IS NULL))
);
CREATE TABLE IF NOT EXISTS runs (
  id uuid PRIMARY KEY, room uuid NOT NULL REFERENCES rooms, trigger_id uuid NOT NULL,
  agent uuid NOT NULL REFERENCES agents, lane text NOT NULL, seq int NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','claimed','running','needs_review','succeeded','cancelled','failed')),
  created timestamptz NOT NULL DEFAULT now(), lease uuid, instance uuid, expires timestamptz,
  result_id uuid UNIQUE, data jsonb NOT NULL, UNIQUE(trigger_id,agent),
  FOREIGN KEY (room,trigger_id) REFERENCES messages(room,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_turn ON runs(lane)
 WHERE status IN ('claimed','running','needs_review');
CREATE INDEX IF NOT EXISTS pending_turns ON runs(status,created);
CREATE INDEX IF NOT EXISTS session_turns ON runs(lane,seq);
CREATE TABLE IF NOT EXISTS events (
  room uuid REFERENCES rooms, seq int, kind text NOT NULL, data jsonb NOT NULL, PRIMARY KEY(room,seq)
);
CREATE TABLE IF NOT EXISTS requests (
  scope text, key uuid, digest text NOT NULL, response jsonb NOT NULL,
  created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(scope,key)
);
CREATE INDEX IF NOT EXISTS claim_expiry ON requests(created) WHERE scope LIKE 'claim:%';
CREATE TABLE IF NOT EXISTS resolutions (
  run_id uuid PRIMARY KEY REFERENCES runs, resolution_id uuid UNIQUE NOT NULL,
  decision text NOT NULL, note text NOT NULL, created timestamptz NOT NULL DEFAULT now()
);
