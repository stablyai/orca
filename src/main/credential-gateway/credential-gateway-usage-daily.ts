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

/** The owner's calendar day (Europe/Bucharest), so a daily budget turns over at their midnight. */
export function gatewayUsageDay(now: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Bucharest',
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

type DailyRow = {
  day: string
  agent: string
  account_id: string
  origin: GatewayUsageOrigin
  requests: number
  input_tokens: number
  output_tokens: number
  cached_input_tokens: number
  limited: number
}

/** One day's gateway usage per agent, account and origin; narrowed to one account or origin. */
export function gatewayUsageByDay(
  db: OrchestrationDb,
  query: { day: string; accountId?: string; origin?: GatewayUsageOrigin }
): GatewayUsageDayRow[] {
  db.db.exec(SCHEMA)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
  const rows = db.db
    .prepare(
      `SELECT * FROM credential_gateway_usage_daily WHERE day = ?
         AND (? IS NULL OR account_id = ?) AND (? IS NULL OR origin = ?)`
    )
    .all(
      query.day,
      query.accountId ?? null,
      query.accountId ?? null,
      query.origin ?? null,
      query.origin ?? null
    ) as DailyRow[]
  return rows.map((row) => ({
    day: row.day,
    agent: row.agent,
    accountId: row.account_id,
    origin: row.origin,
    requests: row.requests,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cachedInputTokens: row.cached_input_tokens,
    limited: row.limited
  }))
}
