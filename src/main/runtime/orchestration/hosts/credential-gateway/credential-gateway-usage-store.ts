import type { OrchestrationDb } from '../../db/orchestration-db'
import type { CredentialGatewayUsage } from '../../../../credential-gateway/credential-gateway-accounting'

/** What the credential gateway counted, kept across coordinator restarts; the provider's own meters stay its own. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS credential_gateway_usage (
  agent               TEXT NOT NULL,
  account_id          TEXT NOT NULL,
  environment_id      TEXT NOT NULL,
  requests            INTEGER NOT NULL,
  input_tokens        INTEGER NOT NULL,
  output_tokens       INTEGER NOT NULL,
  cached_input_tokens INTEGER NOT NULL,
  limited             INTEGER NOT NULL,
  limited_until       INTEGER,
  last_at             INTEGER NOT NULL,
  PRIMARY KEY (agent, account_id, environment_id)
);
`

type UsageRow = {
  agent: string
  account_id: string
  environment_id: string
  requests: number
  input_tokens: number
  output_tokens: number
  cached_input_tokens: number
  limited: number
  limited_until: number | null
  last_at: number
}

// SQLite keys cannot be NULL here; the coordinator's own login and its own launches map to ''.
const NONE = ''

export function saveCredentialGatewayUsage(
  db: OrchestrationDb,
  usage: CredentialGatewayUsage
): void {
  db.db.exec(SCHEMA)
  db.db
    .prepare(
      `INSERT OR REPLACE INTO credential_gateway_usage (agent, account_id, environment_id, requests,
         input_tokens, output_tokens, cached_input_tokens, limited, limited_until, last_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      usage.agent,
      usage.accountId ?? NONE,
      usage.environmentId ?? NONE,
      usage.requests,
      usage.inputTokens,
      usage.outputTokens,
      usage.cachedInputTokens,
      usage.limited,
      usage.limitedUntil,
      usage.lastAt
    )
}

export function loadCredentialGatewayUsage(db: OrchestrationDb): CredentialGatewayUsage[] {
  db.db.exec(SCHEMA)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  const rows = db.db.prepare('SELECT * FROM credential_gateway_usage').all() as UsageRow[]
  return rows.map((row) => ({
    agent: row.agent,
    accountId: row.account_id === NONE ? null : row.account_id,
    environmentId: row.environment_id === NONE ? null : row.environment_id,
    requests: row.requests,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cachedInputTokens: row.cached_input_tokens,
    limited: row.limited,
    limitedUntil: row.limited_until,
    lastAt: row.last_at
  }))
}
