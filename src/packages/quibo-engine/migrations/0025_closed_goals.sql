-- A closed goal is finished or dropped: it is kept, but never off track.
ALTER TABLE goals ADD COLUMN closed_at timestamptz;
