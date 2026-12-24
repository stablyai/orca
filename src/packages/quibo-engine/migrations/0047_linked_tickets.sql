-- Tickets of one change across several apps carry the same group: the id of the ticket they were
-- first linked to. Linking alone writes it. The table's grants, policies and sync triggers cover it.
ALTER TABLE tickets ADD COLUMN group_id text;
CREATE INDEX tickets_group ON tickets (group_id) WHERE group_id IS NOT NULL;
