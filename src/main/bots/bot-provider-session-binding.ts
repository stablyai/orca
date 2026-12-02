import { randomUUID } from 'node:crypto'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { BotAgentReadSchema, type Bot } from '../../shared/bot-types'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { normalizeBotExecutionConfig } from '../../shared/bots/bot-provider-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../runtime/orchestration/db/orchestration-records'
import type { BotProviderCredentialStore } from './bot-provider-credentials'
import type { BotProviderLaunchPlan } from './bot-provider-launch-env'
import { resolveBotExecutionContext } from './bot-provider-resolver'
import type { BotProviderStore } from './bot-provider-store'

export type WorkerBotLineageLookup = {
  /** Walks worker/follow-up/retry dispatch lineage back to the originating session ID, if any. */
  findInitiatingBotSessionId: (sessionId: string, workspaceId: string) => string | null
  /** Reads the workspaceId for a given session ID from the session record store. */
  getSessionWorkspaceId: (sessionId: string) => string | null
}

export type SessionRecordForProvider = {
  sessionId: AgentSessionRecord['sessionId']
  provider: AgentSessionRecord['provider']
  location: Pick<AgentSessionRecord['location'], 'executionHostId' | 'workspaceId'>
}

export type BotProviderSessionResolver = (
  record: SessionRecordForProvider
) => Promise<BotProviderLaunchPlan | null> | BotProviderLaunchPlan | null

function readStringField(row: unknown, key: string): string | null {
  if (typeof row !== 'object' || row === null || !(key in row)) {
    return null
  }
  const value = Object.getOwnPropertyDescriptor(row, key)?.value
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Walks OrchestrationDb dispatches to find the root creator session that spawned a worker. */
export function createOrchestrationWorkerLineageLookup(deps: {
  getOrchestrationDb: () => OrchestrationDb | null
  getSessionWorkspaceId: (sessionId: string) => string | null
}): WorkerBotLineageLookup {
  return {
    findInitiatingBotSessionId: (sessionId, workspaceId) => {
      const db = deps.getOrchestrationDb()
      if (!db) {
        return null
      }
      const initialDispatch = findLatestDispatchForSessionOrWorktree(db, sessionId, workspaceId)
      if (!initialDispatch) {
        return null
      }
      return walkDispatchToRootCreatorSession(db, initialDispatch)
    },
    getSessionWorkspaceId: deps.getSessionWorkspaceId
  }
}

function findLatestDispatchForSessionOrWorktree(
  db: OrchestrationDb,
  sessionId: string,
  workspaceId: string
): DispatchContextRow | null {
  try {
    const bySession: unknown = db.db
      .prepare(
        `SELECT id
         FROM dispatch_contexts
         WHERE assignee_orca_session_id = ?
         ORDER BY rowid DESC
         LIMIT 1`
      )
      .get(sessionId)
    const sessionDispatchId = readStringField(bySession, 'id')
    if (sessionDispatchId) {
      return db.getDispatchContextById(sessionDispatchId) ?? null
    }
    const byWorktree: unknown = db.db
      .prepare(
        `SELECT dispatch_id
         FROM worker_dispatches
         WHERE worktree_id = ?
         ORDER BY rowid DESC
         LIMIT 1`
      )
      .get(workspaceId)
    const worktreeDispatchId = readStringField(byWorktree, 'dispatch_id')
    if (worktreeDispatchId) {
      return db.getDispatchContextById(worktreeDispatchId) ?? null
    }
  } catch {
    return null
  }
  return null
}

function walkDispatchToRootCreatorSession(
  db: OrchestrationDb,
  start: DispatchContextRow
): string | null {
  const visited = new Set<string>()
  let current: DispatchContextRow | undefined = start
  let lastCreatorSession: string | null = start.creator_orca_session_id ?? null

  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    if (current.creator_orca_session_id) {
      lastCreatorSession = current.creator_orca_session_id
    }
    const parentId =
      current.creator_dispatch_id ??
      current.follow_up_of_dispatch_id ??
      current.retry_of_dispatch_id
    if (!parentId) {
      break
    }
    current = db.getDispatchContextById(parentId)
  }
  return lastCreatorSession
}

/** Resolves a BotProviderLaunchPlan for direct Bot sessions (Home/Automation/Retry/Resume) and Bot-spawned Workers. */
export function createBotProviderSessionResolver(deps: {
  getBots: () => readonly Bot[]
  providerStore: BotProviderStore
  credentialStore: BotProviderCredentialStore
  isolatedConfigRoot?: string
  workerLineage?: WorkerBotLineageLookup
}): BotProviderSessionResolver {
  const lookup = createBotLookupIndex(() => deps.getBots())

  return async (record) => {
    let bot = lookup.byHome(record.location.workspaceId)
    let inheritedFromBotId: string | undefined

    if (!bot && deps.workerLineage) {
      const creatorSessionId = deps.workerLineage.findInitiatingBotSessionId(
        record.sessionId,
        record.location.workspaceId
      )
      if (creatorSessionId) {
        const creatorWorkspaceId = deps.workerLineage.getSessionWorkspaceId(creatorSessionId)
        if (creatorWorkspaceId) {
          const parentBot = lookup.byHome(creatorWorkspaceId)
          if (parentBot) {
            bot = parentBot
            inheritedFromBotId = parentBot.id
          }
        }
      }
    }

    if (!bot) {
      return null
    }

    const execution = normalizeBotExecutionConfig(bot.execution)
    if (execution.authMode === 'host_default') {
      return null
    }

    const parsedAgent = BotAgentReadSchema.safeParse(record.provider)
    const effectiveAgent = parsedAgent.success ? parsedAgent.data : bot.agent
    const resolved = await resolveBotExecutionContext({
      bot: { ...bot, agent: effectiveAgent },
      runId: `run_${record.sessionId}_${randomUUID().slice(0, 8)}`,
      executionHostId: record.location.executionHostId,
      providerStore: deps.providerStore,
      credentialStore: deps.credentialStore,
      isolatedConfigRoot: deps.isolatedConfigRoot,
      inheritedFromBotId
    })

    return resolved.launchPlan
  }
}
