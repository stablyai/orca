-- The dispatcher's cap reported with each heartbeat; null until a machine's engine reports one.
ALTER TABLE machines ADD COLUMN max_concurrent integer CHECK (max_concurrent > 0);
