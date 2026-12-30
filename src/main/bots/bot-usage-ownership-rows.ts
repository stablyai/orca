// Runs on the orchestration reader thread; bot-usage-ownership.ts decides ownership from these rows.
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import {
  DISPATCH_LINKS_BY_IDS_SQL,
  dispatchLinkRows,
  type DispatchCreatorLink
} from '../runtime/orchestration/db/dispatch-context/dispatch-links-by-id'

export type BotUsageOwnershipRows = {
  /** Every Dispatch these sessions ever ran, the bot's own or not. */
  assignments: { id: string; sessionId: string; createdAt: string }[]
  links: Pick<
    DispatchCreatorLink,
    'assigneeOrcaSessionId' | 'creatorOrcaSessionId' | 'creatorPaneKey'
  >[]
}

export const USAGE_ASSIGNEE_DISPATCHES_SQL = `SELECT id, assignee_orca_session_id AS sessionId, created_at AS createdAt
  FROM dispatch_contexts INDEXED BY idx_dispatch_assignee_orca_session_id
  WHERE assignee_orca_session_id IN (SELECT value FROM json_each(?))`

export function readBotUsageOwnershipRows(
  { db }: OrchestrationDbConnection,
  args: { sessionIds: readonly string[]; dispatchIds: readonly string[] }
): BotUsageOwnershipRows {
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SQL selects exactly these columns, all NOT NULL for a matched assignee.
    assignments: db
      .prepare(USAGE_ASSIGNEE_DISPATCHES_SQL)
      .all(JSON.stringify(args.sessionIds)) as BotUsageOwnershipRows['assignments'],
    links: dispatchLinkRows(
      db.prepare(DISPATCH_LINKS_BY_IDS_SQL).all(JSON.stringify(args.dispatchIds))
    )
  }
}
