import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { resolveDispatchCreator } from '../runtime/rpc/methods/orchestration/runs/dispatch-creator'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationEntryCaller } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import type { DispatchCreator } from '../runtime/orchestration/db/dispatch-depth'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  countOccupiedBotWorkerSlots,
  countOccupiedBotWorkerSlotsByBot,
  type BotWorkerConcurrencyPolicy,
  type LegacyBotDispatchCandidate
} from '../runtime/orchestration/db/worker-dispatch/bot-worker-concurrency'
import { botOfSession } from './bot-session-tabs'
import { peerBotScopeId, resolvePeerBotWorkerPolicy } from './bot-peer-worker-limit'

export { peerBotScopeId }

const MAX_ANCESTOR_HOPS = 12

type BotLimitRuntime = {
  getOrchestrationDispatchAuthority?: (handle: string) => {
    paneKey?: string | null
    processIncarnation?: string | null
    hostScope?: unknown
    worktreeId?: string | null
  } | null
  bots?: { list(): Bot[] }
}

type BotLookup = {
  byId(botId: string): Bot | null
  bySession(sessionId: string): Bot | null
  byWorkspace(workspaceId: string | null | undefined): Bot | null
  byHandle(handle: string): Bot | null
}

function createBotLookup(runtime: BotLimitRuntime): BotLookup | null {
  const bots = runtime.bots
  if (!bots) {
    return null
  }
  const list = bots.list()
  if (list.length === 0) {
    return null
  }
  const byWorkspace = (workspaceId: string | null | undefined): Bot | null =>
    workspaceId
      ? (botOfHomeWorkspace(list, workspaceId) ??
          list.find((bot) => bot.folderWorkspaceId === workspaceId) ??
          null)
      : null
  return {
    byId: (botId) => list.find((bot) => bot.id === botId) ?? null,
    bySession: (sessionId) =>
      botOfSession(bots, sessionId) ?? list.find((bot) => bot.chatSessionId === sessionId) ?? null,
    byWorkspace,
    byHandle: (handle) =>
      byWorkspace(runtime.getOrchestrationDispatchAuthority?.(handle)?.worktreeId)
  }
}

function resolveBotFromRun(db: OrchestrationDb, lookup: BotLookup, runId: string): Bot | null {
  const run = db.getRun(runId)
  if (!run) {
    return null
  }
  if (run.coordinator_orca_session_id) {
    const bySession = lookup.bySession(run.coordinator_orca_session_id)
    if (bySession) {
      return bySession
    }
  }
  if (run.coordinator_handle) {
    return lookup.byHandle(run.coordinator_handle)
  }
  return null
}

function resolveBotFromDispatchChain(
  db: OrchestrationDb,
  lookup: BotLookup,
  startIds: readonly (string | null | undefined)[]
): Bot | null {
  const visited = new Set<string>()
  const queue = startIds.filter((id): id is string => Boolean(id))
  const seenRunIds: string[] = []
  let hops = 0

  while (queue.length > 0 && hops < MAX_ANCESTOR_HOPS) {
    const id = queue.shift()
    if (!id || visited.has(id)) {
      continue
    }
    visited.add(id)
    hops += 1

    const dispatch = db.getDispatchContextById(id)
    if (!dispatch) {
      continue
    }
    if (dispatch.bot_id) {
      const byId = lookup.byId(dispatch.bot_id)
      if (byId) {
        return byId
      }
    }
    if (dispatch.creator_orca_session_id) {
      const bySession = lookup.bySession(dispatch.creator_orca_session_id)
      if (bySession) {
        return bySession
      }
    }
    if (dispatch.creator_handle) {
      const byHandle = lookup.byHandle(dispatch.creator_handle)
      if (byHandle) {
        return byHandle
      }
    }
    for (const parent of [
      dispatch.creator_dispatch_id,
      dispatch.follow_up_of_dispatch_id,
      dispatch.retry_of_dispatch_id
    ]) {
      if (parent && !visited.has(parent)) {
        queue.push(parent)
      }
    }
    if (!seenRunIds.includes(dispatch.run_id)) {
      seenRunIds.push(dispatch.run_id)
    }
  }
  for (const runId of seenRunIds) {
    const byRun = resolveBotFromRun(db, lookup, runId)
    if (byRun) {
      return byRun
    }
  }
  return null
}

function resolveLegacyCandidateBotId(
  db: OrchestrationDb,
  lookup: BotLookup,
  candidate: LegacyBotDispatchCandidate
): string | null {
  const bot =
    (candidate.creatorDispatchId
      ? resolveBotFromDispatchChain(db, lookup, [candidate.creatorDispatchId])
      : null) ??
    (candidate.creatorOrcaSessionId ? lookup.bySession(candidate.creatorOrcaSessionId) : null) ??
    (candidate.creatorHandle ? lookup.byHandle(candidate.creatorHandle) : null) ??
    resolveBotFromDispatchChain(db, lookup, [
      candidate.followUpOfDispatchId,
      candidate.retryOfDispatchId
    ]) ??
    resolveBotFromRun(db, lookup, candidate.runId)
  return bot?.id ?? null
}

function resolveReuseTerminalAuthority(
  runtime: BotLimitRuntime,
  terminalHandle: string | undefined
): BotWorkerConcurrencyPolicy['reuseTerminal'] {
  if (!terminalHandle) {
    return undefined
  }
  const authority = runtime.getOrchestrationDispatchAuthority?.(terminalHandle)
  if (!authority?.paneKey) {
    return undefined
  }
  return {
    terminalHandle,
    paneKey: authority.paneKey,
    processIncarnation: authority.processIncarnation ?? null,
    hostScope:
      typeof authority.hostScope === 'string'
        ? authority.hostScope
        : authority.hostScope
          ? JSON.stringify(authority.hostScope)
          : null
  }
}

/**
 * Resolves the stable Bot owning a worker start or direct dispatch (across chats, projects, Runs,
 * nested helpers, and peer-coordinated Runs) and builds the DB-enforced concurrency policy.
 */
export function resolveBotWorkerConcurrencyPolicy(
  runtime: BotLimitRuntime,
  db: OrchestrationDb,
  args: {
    botId?: string | null
    creator: DispatchCreator
    callerSession?: OrchestrationEntryCaller
    coordinator?: { terminalHandle?: string | null; orcaSessionId?: string | null } | null
    creatorDispatchId?: string | null
    followUpOf?: string | null
    retryOf?: string | null
    runId?: string | null
    reuseTerminal?: BotWorkerConcurrencyPolicy['reuseTerminal']
    reuseTerminalHandle?: string
  }
): BotWorkerConcurrencyPolicy | undefined {
  const creatorDispatchId =
    args.creatorDispatchId ?? db.resolveCreatorDispatchId(args.creator) ?? undefined
  const reuseTerminal =
    args.reuseTerminal ?? resolveReuseTerminalAuthority(runtime, args.reuseTerminalHandle)

  const peerPolicy = resolvePeerBotWorkerPolicy(db, { ...args, creatorDispatchId, reuseTerminal })
  if (peerPolicy) {
    return peerPolicy
  }

  const lookup = createBotLookup(runtime)
  if (!lookup) {
    return undefined
  }

  // 0. Explicit known Bot ID (e.g. a recorded remote dispatch or Bot settings update).
  let bot: Bot | null = args.botId ? lookup.byId(args.botId) : null

  // 1. Nested helper workers inherit the Bot that owns their parent Dispatch.
  if (!bot && creatorDispatchId) {
    bot = resolveBotFromDispatchChain(db, lookup, [creatorDispatchId])
  }

  // 2. Direct caller / creator / coordinator identity (chat session, home workspace, or terminal).
  if (!bot && args.callerSession?.orcaSessionId) {
    bot = lookup.bySession(args.callerSession.orcaSessionId)
  }
  if (!bot && args.callerSession && args.callerSession.kind !== 'peer') {
    bot = lookup.byWorkspace(args.callerSession.workspaceId)
  }
  if (!bot && args.creator.kind !== 'system' && args.creator.orcaSessionId) {
    bot = lookup.bySession(args.creator.orcaSessionId)
  }
  if (!bot && args.creator.kind === 'terminal') {
    bot = lookup.byHandle(args.creator.handle)
  }
  if (!bot && args.coordinator?.orcaSessionId) {
    bot = lookup.bySession(args.coordinator.orcaSessionId)
  }
  if (!bot && args.coordinator?.terminalHandle) {
    bot = lookup.byHandle(args.coordinator.terminalHandle)
  }

  // 3. Prior attempt lineage (follow-up or retry).
  if (!bot) {
    bot = resolveBotFromDispatchChain(db, lookup, [args.followUpOf, args.retryOf])
  }

  // 4. Run coordinator identity (e.g. CLI `--run <id>` without `--from`).
  if (!bot && args.runId) {
    bot = resolveBotFromRun(db, lookup, args.runId)
  }

  if (!bot) {
    return undefined
  }

  return {
    botId: bot.id,
    botLabel: bot.name || bot.folder || bot.id,
    limit: bot.maxConcurrentWorkers,
    resolveLegacyBotId: (candidate) => resolveLegacyCandidateBotId(db, lookup, candidate),
    reuseTerminal
  }
}

export function resolveStartBotAttribution(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  args: {
    from?: string
    callerSession?: OrchestrationEntryCaller
    coordinator?: { terminalHandle?: string | null; orcaSessionId?: string | null } | null
    creatorDispatchId?: string | null
    followUpOf?: string | null
    retryOf?: string | null
    runId?: string | null
    reuseTerminalHandle?: string
  }
): { creator: DispatchCreator; botConcurrency: BotWorkerConcurrencyPolicy | undefined } {
  const creator = resolveDispatchCreator(runtime, args.from, args.callerSession)
  return {
    creator,
    botConcurrency: resolveBotWorkerConcurrencyPolicy(runtime, db, { ...args, creator })
  }
}

type BotActiveCountRuntime = BotLimitRuntime & {
  getOrchestrationDb?: () => OrchestrationDb
}

/** Counts every currently occupied orchestration worker slot for one Bot across all chats and Runs. */
export function countActiveBotWorkers(runtime: BotActiveCountRuntime, botId: string): number {
  const db = runtime.getOrchestrationDb?.()
  if (!db) {
    return 0
  }
  const lookup = createBotLookup(runtime)
  return countOccupiedBotWorkerSlots(db, {
    botId,
    resolveLegacyBotId: lookup
      ? (candidate) => resolveLegacyCandidateBotId(db, lookup, candidate)
      : undefined
  })
}

/** Active occupied orchestration worker slot count per Bot id for `bots.list`. */
export function countActiveWorkersByBot(runtime: BotActiveCountRuntime): Record<string, number> {
  const db = runtime.getOrchestrationDb?.()
  const bots = runtime.bots?.list()
  if (!db || !bots || bots.length === 0) {
    return {}
  }
  const lookup = createBotLookup(runtime)
  return countOccupiedBotWorkerSlotsByBot(db, {
    botIds: bots.map((bot) => bot.id),
    resolveLegacyBotId: lookup
      ? (candidate) => resolveLegacyCandidateBotId(db, lookup, candidate)
      : undefined
  })
}
