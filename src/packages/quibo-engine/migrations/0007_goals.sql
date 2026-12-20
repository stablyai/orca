CREATE TABLE goals (
  id text PRIMARY KEY,
  title text NOT NULL,
  metric text NOT NULL,
  target numeric NOT NULL CHECK (target > 0),
  current numeric NOT NULL DEFAULT 0 CHECK (current >= 0),
  budget numeric NOT NULL CHECK (budget >= 0),
  deadline timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE milestones (
  id text PRIMARY KEY,
  goal_id text NOT NULL REFERENCES goals (id) ON DELETE CASCADE,
  title text NOT NULL,
  position bigint GENERATED ALWAYS AS IDENTITY
);
CREATE INDEX milestones_by_goal ON milestones (goal_id);

-- One milestone per ticket, so its cost is never counted twice.
CREATE TABLE milestone_tickets (
  ticket_id text PRIMARY KEY REFERENCES tickets (id) ON DELETE CASCADE,
  milestone_id text NOT NULL REFERENCES milestones (id) ON DELETE CASCADE
);
CREATE INDEX milestone_tickets_by_milestone ON milestone_tickets (milestone_id);
