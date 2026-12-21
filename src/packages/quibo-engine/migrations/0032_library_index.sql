-- A search cache over files in git; dropping and re-indexing from git rebuilds it, so it never syncs.
CREATE TABLE library_entries (
  id text PRIMARY KEY,
  source text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('knowledge', 'skill', 'agent', 'rule', 'learning')),
  path text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  body text NOT NULL,
  version text NOT NULL,
  indexed_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', title), 'A') || setweight(to_tsvector('simple', body), 'B')
  ) STORED
);
CREATE INDEX library_entries_source ON library_entries (source, kind);
CREATE INDEX library_entries_search ON library_entries USING gin (search);
