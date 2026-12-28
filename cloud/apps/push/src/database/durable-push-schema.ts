export const DURABLE_PUSH_SCHEMA = `
CREATE TABLE IF NOT EXISTS push_dismissed_events (
  host_fingerprint TEXT NOT NULL,
  notification_epoch TEXT NOT NULL,
  notification_id TEXT NOT NULL,
  notification_seq BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY(host_fingerprint, notification_epoch, notification_id)
);
CREATE INDEX IF NOT EXISTS push_dismissed_retention ON push_dismissed_events(created_at);
CREATE TABLE IF NOT EXISTS push_events (
  event_id TEXT PRIMARY KEY,
  host_fingerprint TEXT NOT NULL,
  kind TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS push_events_quota ON push_events(host_fingerprint, kind, created_at);
CREATE TABLE IF NOT EXISTS push_event_recipients (
  event_id TEXT NOT NULL,
  registration_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY(event_id, registration_id)
);
ALTER TABLE push_event_recipients ADD COLUMN IF NOT EXISTS receipt_id TEXT;
CREATE TABLE IF NOT EXISTS push_delivery_batches (
  batch_id TEXT PRIMARY KEY,
  host_fingerprint TEXT NOT NULL,
  registration_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL,
  due_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  lease_token TEXT,
  lease_until BIGINT NOT NULL,
  attempts BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS push_events_retention ON push_events(created_at);
CREATE INDEX IF NOT EXISTS push_recipients_retention ON push_event_recipients(created_at);
CREATE INDEX IF NOT EXISTS push_batches_expiry ON push_delivery_batches(expires_at);
CREATE INDEX IF NOT EXISTS push_batches_due ON push_delivery_batches(state, due_at);
CREATE INDEX IF NOT EXISTS push_batches_registration ON push_delivery_batches(registration_id, state);
CREATE INDEX IF NOT EXISTS push_batches_pending_device ON push_delivery_batches(registration_id, due_at, created_at, batch_id) WHERE state = 'pending';
`

// The registration's runnable row; push-queue-heads.ts maintains it. PostgreSQL applies these to a
// table in use, so see applyOnlineSchema for what each may block.
const RUNNABLE_COLUMN =
  'ALTER TABLE push_delivery_batches ADD COLUMN IF NOT EXISTS runnable_at BIGINT'
const RUNNABLE_INDEXES = [
  ['UNIQUE INDEX', 'push_batches_head', '(registration_id) WHERE runnable_at IS NOT NULL'],
  ['INDEX', 'push_batches_ready', '(runnable_at, batch_id) WHERE runnable_at IS NOT NULL'],
  // Rows are queued already marked when nothing waits before them, so this holds only the rest.
  [
    'INDEX',
    'push_batches_waiting',
    "(registration_id) WHERE runnable_at IS NULL AND state = 'pending'"
  ]
] as const

const queueHeadSchema = (build: '' | 'CONCURRENTLY '): string[] => [
  RUNNABLE_COLUMN,
  ...RUNNABLE_INDEXES.map(
    ([kind, name, definition]) =>
      `CREATE ${kind} ${build}IF NOT EXISTS ${name} ON push_delivery_batches${definition}`
  )
]
export const POSTGRES_QUEUE_HEAD_SCHEMA = queueHeadSchema('CONCURRENTLY ')
export const SQLITE_QUEUE_HEAD_SCHEMA = queueHeadSchema('')
