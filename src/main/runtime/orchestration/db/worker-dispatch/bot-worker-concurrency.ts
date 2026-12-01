import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import {
  LOCAL_OCCUPYING_ALL_TAGGED_SQL,
  LOCAL_OCCUPYING_BY_BOT_SQL,
  LOCAL_OCCUPYING_LEGACY_SQL,
  REMOTE_ACTIVE_ALL_TAGGED_SQL,
  REMOTE_ACTIVE_BY_DISPATCH_AND_BOT_SQL,
  REMOTE_ACTIVE_BY_DISPATCH_OUTSIDE_ENV_SQL,
  REMOTE_ACTIVE_COUNT_BY_BOT_SQL,
  REMOTE_ACTIVE_COUNT_OUTSIDE_ENV_SQL,
  REMOTE_ACTIVE_LEGACY_SQL,
  REMOTE_FOLLOW_UP_HOLD_ALL_TAGGED_SQL,
  REMOTE_FOLLOW_UP_HOLD_COUNT_BY_BOT_SQL,
  REMOTE_FOLLOW_UP_HOLD_COUNT_OUTSIDE_ENV_SQL,
  REMOTE_RESERVED_ALL_TAGGED_SQL,
  REMOTE_RESERVED_COUNT_BY_BOT_SQL,
  REMOTE_RESERVED_COUNT_OUTSIDE_ENV_SQL,
  REMOTE_RESERVED_LEGACY_SQL
} from './bot-worker-concurrency-sql'
import {
  resolveReuseExcludedDispatchId,
  type BotWorkerReuseTerminal
} from './bot-worker-reuse-slot'

export type { BotWorkerReuseTerminal } from './bot-worker-reuse-slot'
export { resolveReuseExcludedDispatchId } from './bot-worker-reuse-slot'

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
  /** When set, re-reads the live peer_runs limit inside the reservation write transaction. */
  peerLimitLookup?: {
    peerFingerprint: string
    peerBotId: string
    peerRunId?: string
  }
  resolveLegacyBotId?: (candidate: LegacyBotDispatchCandidate) => string | null
  /** Optional reused retained terminal authority; excluded if verified transferable in-tx. */
  reuseTerminal?: BotWorkerReuseTerminal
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
  return explicitExcludeDispatchId ?? resolveReuseExcludedDispatchId(db, policy.reuseTerminal)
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
  dispatch_id?: string
  bot_id: string | null
  run_id: string
  creator_orca_session_id: string | null
  environment_id: string
}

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
  onBotId: (botId: string) => void,
  excludeEnvironmentId?: string,
  excludeRemoteDispatchId?: string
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
      if (excludeEnvironmentId && row.environment_id === excludeEnvironmentId) {
        continue
      }
      if (excludeRemoteDispatchId && row.dispatch_id === excludeRemoteDispatchId) {
        continue
      }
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
  for (const sql of [
    REMOTE_RESERVED_ALL_TAGGED_SQL,
    REMOTE_ACTIVE_ALL_TAGGED_SQL,
    REMOTE_FOLLOW_UP_HOLD_ALL_TAGGED_SQL
  ]) {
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
    excludeRemoteDispatchId?: string
    excludeEnvironmentId?: string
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
  const remoteQueries = args.excludeEnvironmentId
    ? ([
        [REMOTE_RESERVED_COUNT_OUTSIDE_ENV_SQL, [args.botId, args.excludeEnvironmentId]],
        [REMOTE_ACTIVE_COUNT_OUTSIDE_ENV_SQL, [args.botId, args.excludeEnvironmentId]],
        [REMOTE_FOLLOW_UP_HOLD_COUNT_OUTSIDE_ENV_SQL, [args.botId, args.excludeEnvironmentId]]
      ] as const)
    : ([
        [REMOTE_RESERVED_COUNT_BY_BOT_SQL, [args.botId]],
        [REMOTE_ACTIVE_COUNT_BY_BOT_SQL, [args.botId]],
        [REMOTE_FOLLOW_UP_HOLD_COUNT_BY_BOT_SQL, [args.botId]]
      ] as const)
  for (const [sql, params] of remoteQueries) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COUNT(*) always returns one { count } row.
    const row = db.db.prepare(sql).get(...params) as { count: number }
    count += row.count
  }
  if (args.excludeRemoteDispatchId) {
    const excluded = args.excludeEnvironmentId
      ? db.db
          .prepare(REMOTE_ACTIVE_BY_DISPATCH_OUTSIDE_ENV_SQL)
          .get(args.excludeRemoteDispatchId, args.botId, args.excludeEnvironmentId)
      : db.db
          .prepare(REMOTE_ACTIVE_BY_DISPATCH_AND_BOT_SQL)
          .get(args.excludeRemoteDispatchId, args.botId)
    if (excluded !== undefined) {
      count = Math.max(0, count - 1)
    }
  }
  if (args.resolveLegacyBotId) {
    forEachLegacyOccupyingBot(
      db,
      args.excludeDispatchId,
      args.resolveLegacyBotId,
      (resolved) => {
        if (resolved === args.botId) {
          count += 1
        }
      },
      args.excludeEnvironmentId,
      args.excludeRemoteDispatchId
    )
  }

  return count
}

function resolveEffectivePolicyLimit(
  db: OrchestrationDb,
  policy: BotWorkerConcurrencyPolicy
): number | undefined {
  if (!policy.peerLimitLookup) {
    return policy.limit
  }
  const { peerFingerprint, peerBotId, peerRunId } = policy.peerLimitLookup
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT bot_worker_limit returns a single nullable number column.
  const openRow = db.db
    .prepare(
      `SELECT bot_worker_limit FROM peer_runs
       WHERE peer_fingerprint = ? AND bot_id = ? AND state = 'open'
       ORDER BY bot_worker_limit_revision DESC, rowid DESC
       LIMIT 1`
    )
    .get(peerFingerprint, peerBotId) as { bot_worker_limit: number | null } | undefined
  if (openRow !== undefined) {
    return openRow.bot_worker_limit ?? undefined
  }
  if (peerRunId) {
    const byRun = db.getPeerRun(peerRunId)
    if (byRun) {
      return byRun.bot_worker_limit ?? undefined
    }
  }
  return policy.limit
}

/**
 * Throws a structured `bot_worker_limit_reached` error if reserving another worker would exceed
 * the Bot's configured `limit`. Must be called inside the reservation write transaction so
 * concurrent submissions serialize on SQLite's write lock.
 */
export function assertBotWorkerConcurrencyLimit(
  db: OrchestrationDb,
  policy: BotWorkerConcurrencyPolicy | undefined,
  options?: { excludeDispatchId?: string; excludeRemoteDispatchId?: string }
): void {
  if (!policy) {
    return
  }
  const limit = resolveEffectivePolicyLimit(db, policy)
  if (limit === undefined) {
    return
  }
  const occupiedSlots = countOccupiedBotWorkerSlots(db, {
    botId: policy.botId,
    excludeDispatchId: resolveExcludedDispatchId(db, policy, options?.excludeDispatchId),
    excludeRemoteDispatchId: options?.excludeRemoteDispatchId,
    resolveLegacyBotId: policy.resolveLegacyBotId
  })
  if (occupiedSlots < limit) {
    return
  }
  const label = policy.botLabel ? `"${policy.botLabel}"` : policy.botId
  throw new OrchestrationError(
    BOT_WORKER_LIMIT_REACHED_CODE,
    `Bot ${label} has reached its concurrent worker limit (${occupiedSlots}/${limit} slots occupied). Wait for a worker to finish or release a kept-open worker before starting another. No effects were applied.`,
    {
      effectsApplied: false,
      botId: policy.botId,
      limit,
      occupiedSlots,
      nextSteps: [
        'Wait for an active worker to finish and release, or release a kept-open worker with `orca orchestration worker-release --dispatch <dispatch-id>` before starting another.'
      ]
    }
  )
}
