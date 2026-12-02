import { randomUUID } from 'node:crypto'
import { sep } from 'node:path'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { BotAgentReadSchema, type Bot } from '../../shared/bot-types'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import {
  botRequiresProviderBinding,
  normalizeBotExecutionConfig
} from '../../shared/bots/bot-provider-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../runtime/orchestration/db/orchestration-records'
import type { BotProviderCredentialStore } from './bot-provider-credentials'
import type { BotProviderLaunchPlan } from './bot-provider-launch-env'
import { resolveBotExecutionContext } from './bot-provider-resolver'
import type { BotProviderStore } from './bot-provider-store'

export type WorkerLineageResolution =
  | { status: 'not_worker' }
  | { status: 'resolved'; creatorSessionId: string; externalAssignee?: boolean }
  | { status: 'unresolved'; reason: string; cause?: unknown }

export type WorkerBotLineageLookup = {
  /** Resolves worker/follow-up/retry dispatch lineage back to the originating session ID. */
  resolveWorkerLineage: (sessionId: string) => WorkerLineageResolution
  /** Reads the workspaceId for a given session ID from the session record store. */
  getSessionWorkspaceId: (sessionId: string) => string | null
  /** Optional signal identifying sessions registered as orchestration workers when OrchestrationDb is unavailable. */
  isKnownWorkerSession?: (sessionId: string) => boolean
}

export type SessionRecordForProvider = {
  sessionId: AgentSessionRecord['sessionId']
  provider: AgentSessionRecord['provider']
  location: Pick<AgentSessionRecord['location'], 'executionHostId' | 'workspaceId'>
  accountHome?: AgentSessionRecord['accountHome'] | { path?: string }
  launchedAccount?: AgentSessionRecord['launchedAccount']
  acquiredAccount?: AgentSessionRecord['acquiredAccount']
  providerHandleChain?: AgentSessionRecord['providerHandleChain']
}

export type BotProviderSessionResolver = (
  record: SessionRecordForProvider
) => Promise<BotProviderLaunchPlan | null> | BotProviderLaunchPlan | null

const ISOLATED_PROFILES_SEGMENT = 'bot-provider-profiles'

export function isBotProviderIsolatedConfigPath(filePath: string | null | undefined): boolean {
  if (!filePath) {
    return false
  }
  const segments = filePath.split(/[\\/]+/)
  return segments.includes(ISOLATED_PROFILES_SEGMENT)
}

function readNestedHomePath(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  if ('home' in value && typeof value.home === 'string') {
    return value.home
  }
  if ('path' in value && typeof value.path === 'string') {
    return value.path
  }
  if (
    'accountHome' in value &&
    typeof value.accountHome === 'object' &&
    value.accountHome !== null
  ) {
    return readNestedHomePath(value.accountHome)
  }
  if ('recipe' in value && typeof value.recipe === 'object' && value.recipe !== null) {
    return readNestedHomePath(value.recipe)
  }
  return null
}

export function isBotProviderIsolatedRecord(record: SessionRecordForProvider): boolean {
  const accountHomePath = readNestedHomePath(record.accountHome)
  return (
    isBotProviderIsolatedConfigPath(accountHomePath) ||
    isBotProviderIsolatedConfigPath(readNestedHomePath(record.launchedAccount)) ||
    isBotProviderIsolatedConfigPath(readNestedHomePath(record.acquiredAccount)) ||
    accountHomePath?.includes(`${sep}${ISOLATED_PROFILES_SEGMENT}${sep}`) === true
  )
}

function readStringField(row: unknown, key: string): string | null {
  if (typeof row !== 'object' || row === null || !(key in row)) {
    return null
  }
  const value = Object.getOwnPropertyDescriptor(row, key)?.value
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** Walks OrchestrationDb dispatches by assignee session ID only (never by shared worktree) to find the root creator session. */
export function createOrchestrationWorkerLineageLookup(deps: {
  getOrchestrationDb: () => OrchestrationDb | null
  getSessionWorkspaceId: (sessionId: string) => string | null
  /** Optional signal that no orchestration DB file exists on disk yet (so no worker dispatches exist). */
  hasOrchestrationDbFile?: () => boolean
  /** Optional signal identifying sessions known to be orchestration workers when DB is unavailable. */
  isKnownWorkerSession?: (sessionId: string) => boolean
}): WorkerBotLineageLookup {
  return {
    resolveWorkerLineage: (sessionId) => {
      let db: OrchestrationDb | null
      try {
        db = deps.getOrchestrationDb()
      } catch (cause) {
        return {
          status: 'unresolved',
          reason: 'Failed to open orchestration database while verifying worker Bot lineage.',
          cause
        }
      }
      if (!db) {
        if (deps.hasOrchestrationDbFile?.() === false) {
          return { status: 'not_worker' }
        }
        return {
          status: 'unresolved',
          reason: 'Orchestration database is unavailable to verify worker Bot lineage.'
        }
      }
      try {
        const initialDispatch = findLatestDispatchForSession(db, sessionId)
        if (!initialDispatch) {
          return { status: 'not_worker' }
        }
        const walked = walkDispatchToRootCreatorSession(db, initialDispatch, sessionId)
        if (walked.status !== 'resolved') {
          return walked
        }
        const resource = db.getWorkerTerminalResourceByOwner(initialDispatch.id)
        const externalAssignee = resource?.ownership_state === 'external'
        return externalAssignee ? { ...walked, externalAssignee: true } : walked
      } catch (cause) {
        return {
          status: 'unresolved',
          reason: `Failed to query worker lineage for session "${sessionId}".`,
          cause
        }
      }
    },
    getSessionWorkspaceId: deps.getSessionWorkspaceId,
    ...(deps.isKnownWorkerSession ? { isKnownWorkerSession: deps.isKnownWorkerSession } : {})
  }
}

function findLatestDispatchForSession(
  db: OrchestrationDb,
  sessionId: string
): DispatchContextRow | null {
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
  if (!sessionDispatchId) {
    return null
  }
  const row = db.getDispatchContextById(sessionDispatchId)
  if (!row) {
    throw new Error(`Dispatch "${sessionDispatchId}" disappeared while resolving worker lineage.`)
  }
  return row
}

function walkDispatchToRootCreatorSession(
  db: OrchestrationDb,
  start: DispatchContextRow,
  sessionId: string
): WorkerLineageResolution {
  const visited = new Set<string>()
  let current: DispatchContextRow = start
  let lastCreatorSession: string | null = start.creator_orca_session_id ?? null

  while (!visited.has(current.id)) {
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
    if (visited.has(parentId)) {
      break
    }
    const parent = db.getDispatchContextById(parentId)
    if (!parent) {
      return {
        status: 'unresolved',
        reason: `Parent dispatch "${parentId}" not found while resolving worker lineage for session "${sessionId}".`
      }
    }
    current = parent
  }

  if (!lastCreatorSession) {
    return {
      status: 'unresolved',
      reason: `Root dispatch "${current.id}" has no creator session ID for worker "${sessionId}".`
    }
  }
  return { status: 'resolved', creatorSessionId: lastCreatorSession }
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
    const bots = deps.getBots()
    const hasProviderBot = bots.some((entry) => botRequiresProviderBinding(entry.execution))
    const previouslyIsolated = isBotProviderIsolatedRecord(record)

    let bot = lookup.byHome(record.location.workspaceId)
    let inheritedFromBotId: string | undefined
    let externalWorkerAssignee = false

    if (!bot && deps.workerLineage && (hasProviderBot || previouslyIsolated)) {
      const lineage = deps.workerLineage.resolveWorkerLineage(record.sessionId)
      if (lineage.status === 'unresolved') {
        const knownWorkerCheck = deps.workerLineage.isKnownWorkerSession
        // When OrchestrationDb is unavailable, fail closed for provider-isolated or known worker sessions while letting unrelated ordinary chats start.
        if (knownWorkerCheck && !previouslyIsolated && !knownWorkerCheck(record.sessionId)) {
          return null
        }
        throw new BotProviderError('missing_provider_config', lineage.reason, {
          executionHostId: record.location.executionHostId,
          cause: lineage.cause
        })
      }
      if (lineage.status === 'resolved') {
        externalWorkerAssignee = lineage.externalAssignee === true
        const creatorWorkspaceId = deps.workerLineage.getSessionWorkspaceId(
          lineage.creatorSessionId
        )
        const parentBot = creatorWorkspaceId
          ? lookup.byHome(creatorWorkspaceId)
          : (bots.find((entry) => entry.chatSessionId === lineage.creatorSessionId) ?? null)
        if (parentBot) {
          bot = parentBot
          inheritedFromBotId = parentBot.id
        } else if (!creatorWorkspaceId) {
          throw new BotProviderError(
            'missing_provider_config',
            `Initiating session "${lineage.creatorSessionId}" for worker "${record.sessionId}" was deleted or cannot be resolved; refusing to fall back to host default authentication.`,
            { executionHostId: record.location.executionHostId }
          )
        }
      }
    }

    if (!bot) {
      if (previouslyIsolated) {
        throw new BotProviderError(
          'missing_provider_config',
          `Session "${record.sessionId}" was previously bound to an isolated Bot provider profile, but its Bot or worker lineage could not be resolved; refusing to fall back to host default authentication.`,
          { executionHostId: record.location.executionHostId }
        )
      }
      return null
    }

    const execution = normalizeBotExecutionConfig(bot.execution)
    if (execution.authMode === 'host_default') {
      return null
    }

    // Never silently switch a pre-existing host-authenticated ordinary session onto a Bot's independent API key.
    if (inheritedFromBotId && !previouslyIsolated) {
      const hasPriorHostAuth =
        Boolean(record.launchedAccount) ||
        Boolean(record.acquiredAccount) ||
        (Array.isArray(record.providerHandleChain) && record.providerHandleChain.length > 0)
      if (hasPriorHostAuth || externalWorkerAssignee) {
        throw new BotProviderError(
          'incompatible_provider_adapter',
          `Refusing to switch pre-existing host-authenticated session "${record.sessionId}" onto Bot "${bot.id}"'s independent API provider. Dispatch a dedicated worker session instead.`,
          { executionHostId: record.location.executionHostId }
        )
      }
    }

    const parsedAgent = BotAgentReadSchema.safeParse(record.provider)
    if (!parsedAgent.success) {
      throw new BotProviderError(
        'incompatible_provider_adapter',
        `Session agent "${record.provider}" is incompatible with independent Bot provider execution.`,
        { executionHostId: record.location.executionHostId }
      )
    }
    const effectiveAgent = parsedAgent.data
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
