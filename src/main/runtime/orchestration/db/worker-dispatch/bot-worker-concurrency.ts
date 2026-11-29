import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'

export const BOT_WORKER_LIMIT_REACHED_CODE = 'bot_worker_limit_reached'

/** Fields available when resolving pre-v53 in-flight rows whose `bot_id` column is null. */
export type LegacyBotDispatchCandidate = {
  runId: string
  creatorDispatchId?: string | null
  creatorHandle?: string | null
  creatorOrcaSessionId?: string | null
  followUpOfDispatchId?: string | null
  retryOfDispatchId?: string | null
}

/**
 * Per-Bot concurrent worker policy evaluated inside a DB reservation transaction.
 * When `limit` is undefined, `botId` is still stamped on the new row so a limit configured later
 * accounts for already-running workers immediately.
 */
export type BotWorkerConcurrencyPolicy = {
  botId: string
  botLabel?: string
  limit?: number
  resolveLegacyBotId?: (candidate: LegacyBotDispatchCandidate) => string | null
  /** Optional reused retained terminal authority; excluded if verified transferable in-tx. */
  reuseTerminal?: {
    terminalHandle: string
    paneKey: string
    processIncarnation: string
    hostScope: string | null
  }
}

export function resolveInheritedBotId(
  db: OrchestrationDb,
  explicitBotId: string | undefined,
  earlierDispatchIds: readonly (string | null | undefined)[]
): string | null {
  if (explicitBotId) {
    return explicitBotId
  }
  for (const earlier of earlierDispatchIds) {
    if (!earlier) {
      continue
    }
    const botId = db.getDispatchContextById(earlier)?.bot_id
    if (botId) {
      return botId
    }
  }
  return null
}

function resolveExcludedDispatchId(
  db: OrchestrationDb,
  policy: BotWorkerConcurrencyPolicy,
  explicitExcludeDispatchId?: string
): string | undefined {
  if (explicitExcludeDispatchId) {
    return explicitExcludeDispatchId
  }
  if (!policy.reuseTerminal) {
    return undefined
  }
  const transferable = db.findTransferableWorkerTerminalResource(policy.reuseTerminal)
  return transferable?.owner_dispatch_id
}

type LocalOccupyingRow = {
  id: string
  bot_id: string | null
  run_id: string
  creator_dispatch_id: string | null
  creator_handle: string | null
  creator_orca_session_id: string | null
  follow_up_of_dispatch_id: string | null
  retry_of_dispatch_id: string | null
}

type RemoteOccupyingRow = {
  bot_id: string | null
  run_id: string
  creator_orca_session_id: string | null
}

const LOCAL_OCCUPYING_DISPATCHES_SQL = `
  SELECT
    d.id,
    d.bot_id,
    d.run_id,
    d.creator_dispatch_id,
    d.creator_handle,
    d.creator_orca_session_id,
    d.follow_up_of_dispatch_id,
    d.retry_of_dispatch_id
  FROM dispatch_contexts d
  LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
  WHERE (
    (
      w.dispatch_id IS NOT NULL
      AND w.state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned')
      AND NOT EXISTS (
        SELECT 1 FROM worker_terminal_resources r
        WHERE r.owner_dispatch_id = d.id
          AND r.release_state = 'released'
      )
    )
    OR (w.dispatch_id IS NULL AND d.status IN ('pending', 'dispatched'))
    OR EXISTS (
      SELECT 1 FROM worker_terminal_resources r
      WHERE r.owner_dispatch_id = d.id
        AND r.ownership_state = 'owned'
        AND r.release_state <> 'released'
    )
    OR EXISTS (
      SELECT 1 FROM federated_dispatches f
      WHERE f.dispatch_id = d.id
        AND f.home_auto_release_state = 'armed'
    )
  )
`

const REMOTE_RESERVED_PLACEMENTS_SQL = `
  SELECT
    p.bot_id,
    p.run_id,
    p.creator_orca_session_id
  FROM remote_placements p
  JOIN remote_run_links l
    ON l.conversation_id = p.conversation_id
   AND l.state = 'open'
  WHERE p.state = 'reserved'
`

const REMOTE_ACTIVE_DISPATCHES_SQL = `
  SELECT
    rd.bot_id,
    rd.run_id,
    rd.creator_orca_session_id
  FROM remote_dispatches rd
  JOIN remote_run_links l
    ON l.conversation_id = rd.conversation_id
   AND l.state = 'open'
  WHERE rd.task_settled_here = 0
    AND (
      (rd.worker_state IS NULL AND rd.status IN ('pending', 'dispatched'))
      OR (
        rd.worker_state IS NOT NULL
        AND rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned')
      )
    )
`

function matchesBot(
  botId: string,
  storedBotId: string | null,
  candidate: LegacyBotDispatchCandidate,
  resolveLegacyBotId?: (candidate: LegacyBotDispatchCandidate) => string | null
): boolean {
  if (storedBotId !== null) {
    return storedBotId === botId
  }
  return resolveLegacyBotId ? resolveLegacyBotId(candidate) === botId : false
}

/**
 * Counts every orchestration worker slot currently occupied by `botId` across all chats, projects,
 * and Runs: pending starts, running workers, kept-open workers awaiting release, and active remote
 * placements/dispatches.
 */
export function countOccupiedBotWorkerSlots(
  db: OrchestrationDb,
  args: {
    botId: string
    excludeDispatchId?: string
    resolveLegacyBotId?: (candidate: LegacyBotDispatchCandidate) => string | null
  }
): number {
  let occupied = 0

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQL projection matches LocalOccupyingRow columns.
  const localRows = db.db.prepare(LOCAL_OCCUPYING_DISPATCHES_SQL).all() as LocalOccupyingRow[]
  for (const row of localRows) {
    if (args.excludeDispatchId && row.id === args.excludeDispatchId) {
      continue
    }
    if (
      matchesBot(
        args.botId,
        row.bot_id,
        {
          runId: row.run_id,
          creatorDispatchId: row.creator_dispatch_id,
          creatorHandle: row.creator_handle,
          creatorOrcaSessionId: row.creator_orca_session_id,
          followUpOfDispatchId: row.follow_up_of_dispatch_id,
          retryOfDispatchId: row.retry_of_dispatch_id
        },
        args.resolveLegacyBotId
      )
    ) {
      occupied += 1
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQL projection matches RemoteOccupyingRow columns.
  const remotePlacements = db.db
    .prepare(REMOTE_RESERVED_PLACEMENTS_SQL)
    .all() as RemoteOccupyingRow[]
  for (const row of remotePlacements) {
    if (
      matchesBot(
        args.botId,
        row.bot_id,
        {
          runId: row.run_id,
          creatorOrcaSessionId: row.creator_orca_session_id
        },
        args.resolveLegacyBotId
      )
    ) {
      occupied += 1
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQL projection matches RemoteOccupyingRow columns.
  const remoteDispatches = db.db.prepare(REMOTE_ACTIVE_DISPATCHES_SQL).all() as RemoteOccupyingRow[]
  for (const row of remoteDispatches) {
    if (
      matchesBot(
        args.botId,
        row.bot_id,
        {
          runId: row.run_id,
          creatorOrcaSessionId: row.creator_orca_session_id
        },
        args.resolveLegacyBotId
      )
    ) {
      occupied += 1
    }
  }

  return occupied
}

/**
 * Throws a structured `bot_worker_limit_reached` error if reserving another worker would exceed
 * the Bot's configured `limit`. Must be called inside the reservation write transaction so
 * concurrent submissions serialize on SQLite's write lock.
 */
export function assertBotWorkerConcurrencyLimit(
  db: OrchestrationDb,
  policy: BotWorkerConcurrencyPolicy | undefined,
  options?: { excludeDispatchId?: string }
): void {
  if (!policy || policy.limit === undefined) {
    return
  }
  const occupiedSlots = countOccupiedBotWorkerSlots(db, {
    botId: policy.botId,
    excludeDispatchId: resolveExcludedDispatchId(db, policy, options?.excludeDispatchId),
    resolveLegacyBotId: policy.resolveLegacyBotId
  })
  if (occupiedSlots < policy.limit) {
    return
  }
  const label = policy.botLabel ? `"${policy.botLabel}"` : policy.botId
  throw new OrchestrationError(
    BOT_WORKER_LIMIT_REACHED_CODE,
    `Bot ${label} has reached its concurrent worker limit (${occupiedSlots}/${policy.limit} slots occupied). Wait for a worker to finish or release a kept-open worker before starting another. No effects were applied.`,
    {
      effectsApplied: false,
      botId: policy.botId,
      limit: policy.limit,
      occupiedSlots,
      nextSteps: [
        'Wait for an active worker to finish and release, or release a kept-open worker with `orca orchestration worker-release --dispatch <dispatch-id>` before starting another.'
      ]
    }
  )
}
