import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'

/** What a gateway launch was for: a worker's own agent, a review run, a command job, or the
 *  coordinator's own agents (no grant). Read from the grant the launch was issued under. */
export type GatewayUsageOrigin = 'worker' | 'review' | 'job' | 'coordinator'

export function gatewayUsageOrigin(grantId: string | null): GatewayUsageOrigin {
  if (grantId === null) {
    return 'coordinator'
  }
  if (grantId.startsWith('review-')) {
    return 'review'
  }
  return grantId.startsWith('job:') ? 'job' : 'worker'
}

/** The coordinator's local calendar day, so a daily budget turns over at its owner's midnight. */
export function gatewayUsageDay(now: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now)
}

export type GatewayUsageDayRow = {
  day: string
  agent: string
  /** '' for the coordinator's own CLI login. */
  accountId: string
  origin: GatewayUsageOrigin
  requests: number
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  limited: number
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS credential_gateway_usage_daily (
  day                 TEXT NOT NULL,
  agent               TEXT NOT NULL,
  account_id          TEXT NOT NULL,
  origin              TEXT NOT NULL,
  requests            INTEGER NOT NULL,
  input_tokens        INTEGER NOT NULL,
  output_tokens       INTEGER NOT NULL,
  cached_input_tokens INTEGER NOT NULL,
  limited             INTEGER NOT NULL,
  PRIMARY KEY (day, agent, account_id, origin)
);
`

/** Adds one gateway request to its day's row. */
export function addGatewayUsageDay(db: OrchestrationDb, entry: GatewayUsageDayRow): void {
  db.db.exec(SCHEMA)
  db.db
    .prepare(
      `INSERT INTO credential_gateway_usage_daily (day, agent, account_id, origin, requests, input_tokens,
         output_tokens, cached_input_tokens, limited) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (day, agent, account_id, origin) DO UPDATE SET
         requests = requests + excluded.requests,
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         cached_input_tokens = cached_input_tokens + excluded.cached_input_tokens,
         limited = limited + excluded.limited`
    )
    .run(
      entry.day,
      entry.agent,
      entry.accountId,
      entry.origin,
      entry.requests,
      entry.inputTokens,
      entry.outputTokens,
      entry.cachedInputTokens,
      entry.limited
    )
}
