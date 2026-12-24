-- When a computer's app last followed the engine. Kept apart from last_seen_at, the heartbeat of a
-- computer that runs agents: an open app must not keep the claims of one whose engine died.
ALTER TABLE machines ADD COLUMN last_connected_at timestamptz;
