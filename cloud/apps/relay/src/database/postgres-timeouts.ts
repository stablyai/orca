export const POSTGRES_LOCK_TIMEOUT_MS = 1_000
// Three attempts × 5s timeout = 15s, half the 30s renewal tick, leaving connect-timeout room.
export const POSTGRES_STATEMENT_TIMEOUT_MS = 5_000
// Allow routine 5–7s VM stalls to deliver already-timed replies; shorter read deadlines would destroy otherwise healthy clients (connect-burst RCA).
const POSTGRES_READ_TIMEOUT_MARGIN_MS = 10_000

export function relayPostgresStatementTimeoutMs(
  env: NodeJS.ProcessEnv = process.env
): number {
  const configured = env.ORCA_RELAY_POSTGRES_STATEMENT_TIMEOUT_MS
  if (configured === undefined || configured === '') {
    return POSTGRES_STATEMENT_TIMEOUT_MS
  }
  const milliseconds = Number(configured)
  // 0 is PostgreSQL's "no timeout"; refusing it keeps the deadline this exists
  // to enforce from being disabled by a typo in an environment variable.
  if (!Number.isInteger(milliseconds) || milliseconds < 1) {
    throw new Error('invalid_statement_timeout')
  }
  return milliseconds
}

export function relayPostgresReadTimeoutMarginMs(
  env: NodeJS.ProcessEnv = process.env
): number {
  const configured = env.ORCA_RELAY_POSTGRES_READ_TIMEOUT_MARGIN_MS
  if (configured === undefined || configured === '') {
    return POSTGRES_READ_TIMEOUT_MARGIN_MS
  }
  const milliseconds = Number(configured)
  if (!Number.isInteger(milliseconds) || milliseconds < 1) {
    throw new Error('invalid_read_timeout_margin')
  }
  return milliseconds
}
