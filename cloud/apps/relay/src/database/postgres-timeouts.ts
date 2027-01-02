export const POSTGRES_LOCK_TIMEOUT_MS = 1_000
// Three attempts × 5s timeout = 15s, half the 30s renewal tick, leaving connect-timeout room.
const POSTGRES_STATEMENT_TIMEOUT_MS = 5_000
// Allow routine 5–7s VM stalls to deliver already-timed replies; shorter read deadlines would destroy otherwise healthy clients (connect-burst RCA).
const POSTGRES_READ_TIMEOUT_MARGIN_MS = 10_000

function positiveMs(configured: string | undefined, fallback: number, errorCode: string): number {
  if (configured === undefined || configured === '') {
    return fallback
  }
  const milliseconds = Number(configured)
  if (!Number.isInteger(milliseconds) || milliseconds < 1) {
    throw new Error(errorCode)
  }
  return milliseconds
}

export function relayPostgresStatementTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  // 0 is PostgreSQL's "no timeout"; refusing it keeps a typo from disabling the deadline.
  return positiveMs(
    env.ORCA_RELAY_POSTGRES_STATEMENT_TIMEOUT_MS,
    POSTGRES_STATEMENT_TIMEOUT_MS,
    'invalid_statement_timeout'
  )
}

export function relayPostgresReadTimeoutMarginMs(env: NodeJS.ProcessEnv = process.env): number {
  return positiveMs(
    env.ORCA_RELAY_POSTGRES_READ_TIMEOUT_MARGIN_MS,
    POSTGRES_READ_TIMEOUT_MARGIN_MS,
    'invalid_read_timeout_margin'
  )
}
