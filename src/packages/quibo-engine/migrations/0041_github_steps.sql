-- What the steps that wait for GitHub go by. The tables' policies and triggers cover the columns.
ALTER TABLE ticket_facts ADD COLUMN head_sha text;
-- When that commit was first seen as the pull request's last one.
ALTER TABLE ticket_facts ADD COLUMN head_seen_at timestamptz;
-- Its checks, requested changes and open review threads. The texts are untrusted.
ALTER TABLE ticket_facts ADD COLUMN review jsonb;

-- The last PASS: {step, commit, delivered, at}. `delivered` is the head the engine last pushed.
ALTER TABLE ticket_positions ADD COLUMN tested jsonb;
-- The merge that took the ticket past its merge step: {number, at}.
ALTER TABLE ticket_positions ADD COLUMN merged jsonb;
-- Only a later merge counts, so an old one never passes a new round. Null counts any.
ALTER TABLE ticket_positions ADD COLUMN merges_from timestamptz;
