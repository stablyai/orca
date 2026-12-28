import type { OrchestrationDbConnection } from '../orchestration-db'

/** When a bot last took a question, from Orca's own record of requests to it. */
export function readLastQuestionToBotAt(
  connection: OrchestrationDbConnection,
  { botId }: { botId: string }
): number | undefined {
  const row = connection.db
    .prepare(
      "SELECT MAX(created_at) AS at FROM bot_requests WHERE to_bot_id = ? AND purpose = 'question'"
    )
    .get(botId)
  const at = typeof row?.at === 'string' ? Date.parse(`${row.at.replace(' ', 'T')}Z`) : Number.NaN
  return Number.isFinite(at) ? at : undefined
}
