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
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../runtime/orchestration/db/orchestration-records'
import type { BotProviderCredentialStore } from './bot-provider-credentials'
import type { BotProviderLaunchPlan } from './bot-provider-launch-env'
import { resolveBotExecutionContext } from './bot-provider-resolver'
import type { BotProviderStore } from './bot-provider-store'

export type WorkerLineageResolution =
  | { status: 'not_worker' }
  | { status: 'resolved'; creatorSessionId: string }
  | { status: 'unresolved'; reason: string; cause?: unknown }

export type WorkerBotLineageLookup = {
  /** Resolves worker/follow-up/retry dispatch lineage back to the originating session ID. */
  resolveWorkerLineage: (sessionId: string) => WorkerLineageResolution
  /** Reads the workspaceId for a given session ID from the session record store. */
  getSessionWorkspaceId: (sessionId: string) => string | null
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

function hasPriorHostAuthEvidence(record: SessionRecordForProvider): boolean {
  return (
    Boolean(record.launchedAccount) ||
    Boolean(record.acquiredAccount) ||
    (Array.isArray(record.providerHandleChain) && record.providerHandleChain.length > 0)
  )
}

/** Provider Bots may only reuse fresh at-rest or already-isolated chats inside their own home workspace. */
export function isReusableBotChatForProvider(
  bot: Pick<Bot, 'agent' | 'folderWorkspaceId' | 'execution'>,
  record: SessionRecordForProvider | null | undefined
): boolean {
  if (!record || record.provider !== bot.agent) {
    return false
  }
  if (!botRequiresProviderBinding(normalizeBotExecutionConfig(bot.execution))) {
    return true
  }
  if (record.location.workspaceId !== folderWorkspaceKey(bot.folderWorkspaceId)) {
    return false
  }
  return isBotProviderIsolatedRecord(record) || !hasPriorHostAuthEvidence(record)
}

export function assertReusableBotChatForProvider(
  bot: Pick<Bot, 'name' | 'agent' | 'folderWorkspaceId' | 'execution'>,
  sessionId: string,
  record: SessionRecordForProvider | null | undefined
): string {
  if (
    botRequiresProviderBinding(normalizeBotExecutionConfig(bot.execution)) &&
    !isReusableBotChatForProvider(bot, record)
  ) {
    throw new BotProviderError(
      'incompatible_provider_adapter',
      `Provider Bot "${bot.name}" 首版不得接管或复用已存在的非隔离 chat（${sessionId}）。`
    )
  }
  return sessionId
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
        return walkDispatchToRootCreatorSession(db, initialDispatch, sessionId)
      } catch (cause) {
        return {
          status: 'unresolved',
          reason: `Failed to query worker lineage for session "${sessionId}".`,
          cause
        }
      }
    },
    getSessionWorkspaceId: deps.getSessionWorkspaceId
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

/** Resolves a BotProviderLaunchPlan for direct Bot home sessions (Home/Automation/Retry/Resume). Phase 1 provider Bots do not dispatch Workers. */
export function createBotProviderSessionResolver(deps: {
  getBots: () => readonly Bot[]
  providerStore: BotProviderStore
  credentialStore: BotProviderCredentialStore
  isolatedConfigRoot?: string
}): BotProviderSessionResolver {
  const lookup = createBotLookupIndex(() => deps.getBots())

  return async (record) => {
    const previouslyIsolated = isBotProviderIsolatedRecord(record)
    const bot = lookup.byHome(record.location.workspaceId)

    if (!bot) {
      if (previouslyIsolated) {
        throw new BotProviderError(
          'missing_provider_config',
          `Session "${record.sessionId}" was previously bound to an isolated Bot provider profile, but its Bot could not be resolved; refusing to fall back to host default authentication.`,
          { executionHostId: record.location.executionHostId }
        )
      }
      return null
    }

    const execution = normalizeBotExecutionConfig(bot.execution)
    if (execution.authMode === 'host_default') {
      return null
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
      isolatedConfigRoot: deps.isolatedConfigRoot
    })

    return resolved.launchPlan
  }
}
