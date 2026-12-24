-- Lets a person stop agents on the only computer. Local only: like machine_tokens, it never syncs.
CREATE TABLE machine_owner_keys (
  machine_id text PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  public_key text NOT NULL,
  -- A proof works once: the next one must be newer.
  last_proof_at timestamptz
);

-- A token agents could read, kept while they finish. It never speaks for a person again.
ALTER TABLE machine_tokens ADD COLUMN machine_only boolean NOT NULL DEFAULT false;
