-- Work the organisation keeps to itself, never sent to Notion, and the standing agent it is for.
-- No ticket that exists is internal. The table's grants, policies and sync triggers cover new columns.
ALTER TABLE tickets
  ADD COLUMN internal boolean NOT NULL DEFAULT false,
  ADD COLUMN assigned_to text CHECK (assigned_to IN ('lead', 'architect', 'security')),
  ADD CONSTRAINT tickets_internal_assigned CHECK (assigned_to IS NULL OR internal);
