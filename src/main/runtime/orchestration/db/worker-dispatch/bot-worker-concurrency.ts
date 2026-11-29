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

const LOCAL_OCCUPYING_CTE_SQL = `
  WITH occupying_ids(id) AS (
    SELECT w.dispatch_id AS id
    FROM worker_dispatches w
    WHERE w.state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')
      AND NOT EXISTS (
        SELECT 1 FROM worker_terminal_resources r
        WHERE r.owner_dispatch_id = w.dispatch_id
          AND r.release_state = 'released'
      )
    UNION
    SELECT d.id
    FROM dispatch_contexts d
    WHERE d.status IN ('pending', 'dispatched')
      AND NOT EXISTS (
        SELECT 1 FROM worker_dispatches w WHERE w.dispatch_id = d.id
      )
    UNION
    SELECT r.owner_dispatch_id AS id
    FROM worker_terminal_resources r
    WHERE r.release_state = 'retained'
      AND r.ownership_state = 'owned'
      AND r.retained_reason IN ('user_kept', 'user_requested')
  )
`

const LOCAL_OCCUPYING_BY_BOT_SQL = `
  ${LOCAL_OCCUPYING_CTE_SQL}
  SELECT d.id
  FROM occupying_ids occ
  JOIN dispatch_contexts d ON d.id = occ.id
  WHERE d.bot_id = ?
`

const LOCAL_OCCUPYING_LEGACY_SQL = `
  ${LOCAL_OCCUPYING_CTE_SQL}
  SELECT
    d.id,
    d.bot_id,
    d.run_id,
    d.creator_dispatch_id,
    d.creator_handle,
    d.creator_orca_session_id,
    d.follow_up_of_dispatch_id,
    d.retry_of_dispatch_id
  FROM occupying_ids occ
  JOIN dispatch_contexts d ON d.id = occ.id
  WHERE d.bot_id IS NULL
`

const LOCAL_OCCUPYING_ALL_TAGGED_SQL = `
  ${LOCAL_OCCUPYING_CTE_SQL}
  SELECT d.id, d.bot_id
  FROM occupying_ids occ
  JOIN dispatch_contexts d ON d.id = occ.id
  WHERE d.bot_id IS NOT NULL
`

// Matches REMOTE_LIVE (task_settled_here <> ABANDONED_HERE = 2): unanswered stops keep occupying
// their slot until the paired server confirms the worker ended or the attempt is abandoned here.
const REMOTE_ACTIVE_PREDICATE_SQL = `
  rd.task_settled_here <> 2
  AND (
    (rd.worker_state IS NULL AND rd.status IN ('pending', 'dispatched'))
    OR (
      rd.worker_state IS NOT NULL
      AND rd.worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned')
    )
  )
`

const remoteReservedSql = (select: string, predicate: string): string => `
  SELECT ${select} FROM remote_placements p
  JOIN remote_run_links l ON l.conversation_id = p.conversation_id AND l.state = 'open'
  WHERE ${predicate} AND p.state = 'reserved'`

const remoteActiveSql = (select: string, predicate: string): string => `
  SELECT ${select} FROM remote_dispatches rd
  JOIN remote_run_links l ON l.conversation_id = rd.conversation_id AND l.state = 'open'
  WHERE ${predicate} AND ${REMOTE_ACTIVE_PREDICATE_SQL}`

const REMOTE_RESERVED_COUNT_BY_BOT_SQL = remoteReservedSql('COUNT(*) AS count', 'p.bot_id = ?')
const REMOTE_RESERVED_ALL_TAGGED_SQL = remoteReservedSql('p.bot_id', 'p.bot_id IS NOT NULL')
const REMOTE_RESERVED_LEGACY_SQL = remoteReservedSql(
  'p.bot_id, p.run_id, p.creator_orca_session_id',
  'p.bot_id IS NULL'
)
const REMOTE_ACTIVE_COUNT_BY_BOT_SQL = remoteActiveSql('COUNT(*) AS count', 'rd.bot_id = ?')
const REMOTE_ACTIVE_ALL_TAGGED_SQL = remoteActiveSql('rd.bot_id', 'rd.bot_id IS NOT NULL')
const REMOTE_ACTIVE_LEGACY_SQL = remoteActiveSql(
  'rd.bot_id, rd.run_id, rd.creator_orca_session_id',
  'rd.bot_id IS NULL'
)

function toLegacyCandidate(row: LocalOccupyingRow): LegacyBotDispatchCandidate {
  return {
    runId: row.run_id,
    creatorDispatchId: row.creator_dispatch_id,
    creatorHandle: row.creator_handle,
    creatorOrcaSessionId: row.creator_orca_session_id,
    followUpOfDispatchId: row.follow_up_of_dispatch_id,
    retryOfDispatchId: row.retry_of_dispatch_id
  }
}

function forEachLegacyOccupyingBot(
  db: OrchestrationDb,
  excludeDispatchId: string | undefined,
  resolveLegacyBotId: (candidate: LegacyBotDispatchCandidate) => string | null,
  onBotId: (botId: string) => void
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQL projection matches LocalOccupyingRow columns.
  const localLegacy = db.db.prepare(LOCAL_OCCUPYING_LEGACY_SQL).all() as LocalOccupyingRow[]
  for (const row of localLegacy) {
    if (excludeDispatchId && row.id === excludeDispatchId) {
      continue
    }
    const resolved = resolveLegacyBotId(toLegacyCandidate(row))
    if (resolved) {
      onBotId(resolved)
    }
  }
  for (const sql of [REMOTE_RESERVED_LEGACY_SQL, REMOTE_ACTIVE_LEGACY_SQL]) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQL projection matches RemoteOccupyingRow columns.
    const rows = db.db.prepare(sql).all() as RemoteOccupyingRow[]
    for (const row of rows) {
      const resolved = resolveLegacyBotId({
        runId: row.run_id,
        creatorOrcaSessionId: row.creator_orca_session_id
      })
      if (resolved) {
        onBotId(resolved)
      }
    }
  }
}

/**
 * Counts currently occupied orchestration worker slots per Bot in a single indexed pass across
 * local dispatches, explicitly kept-open terminals, and active remote placements/dispatches.
 */
export function countOccupiedBotWorkerSlotsByBot(
  db: OrchestrationDb,
  args: {
    botIds: readonly string[]
    excludeDispatchId?: string
    resolveLegacyBotId?: (candidate: LegacyBotDispatchCandidate) => string | null
  }
): Record<string, number> {
  const counts: Record<string, number> = {}
  const allowed = new Set(args.botIds)
  for (const botId of args.botIds) {
    counts[botId] = 0
  }
  if (allowed.size === 0) {
    return counts
  }

  const add = (botId: string) => {
    if (allowed.has(botId)) {
      counts[botId] = (counts[botId] ?? 0) + 1
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQL projection matches { id, bot_id }.
  const localTagged = db.db.prepare(LOCAL_OCCUPYING_ALL_TAGGED_SQL).all() as {
    id: string
    bot_id: string
  }[]
  for (const row of localTagged) {
    if (!args.excludeDispatchId || row.id !== args.excludeDispatchId) {
      add(row.bot_id)
    }
  }
  for (const sql of [REMOTE_RESERVED_ALL_TAGGED_SQL, REMOTE_ACTIVE_ALL_TAGGED_SQL]) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQL projection matches { bot_id }.
    const rows = db.db.prepare(sql).all() as { bot_id: string }[]
    for (const row of rows) {
      add(row.bot_id)
    }
  }
  if (args.resolveLegacyBotId) {
    forEachLegacyOccupyingBot(db, args.excludeDispatchId, args.resolveLegacyBotId, add)
  }

  return counts
}

/**
 * Counts every orchestration worker slot currently occupied by `botId` across all chats, projects,
 * and Runs using Bot-filtered indexed queries: pending starts, running workers, explicitly
 * kept-open workers awaiting release, and active remote placements/dispatches.
 */
export function countOccupiedBotWorkerSlots(
  db: OrchestrationDb,
  args: {
    botId: string
    excludeDispatchId?: string
    resolveLegacyBotId?: (candidate: LegacyBotDispatchCandidate) => string | null
  }
): number {
  let count = 0

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQL projection matches { id }.
  const localRows = db.db.prepare(LOCAL_OCCUPYING_BY_BOT_SQL).all(args.botId) as { id: string }[]
  for (const row of localRows) {
    if (!args.excludeDispatchId || row.id !== args.excludeDispatchId) {
      count += 1
    }
  }
  for (const sql of [REMOTE_RESERVED_COUNT_BY_BOT_SQL, REMOTE_ACTIVE_COUNT_BY_BOT_SQL]) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COUNT(*) always returns one { count } row.
    const row = db.db.prepare(sql).get(args.botId) as { count: number }
    count += row.count
  }
  if (args.resolveLegacyBotId) {
    forEachLegacyOccupyingBot(db, args.excludeDispatchId, args.resolveLegacyBotId, (resolved) => {
      if (resolved === args.botId) {
        count += 1
      }
    })
  }

  return count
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
