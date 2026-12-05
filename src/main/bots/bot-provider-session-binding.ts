import { randomUUID } from 'node:crypto'
import { sep } from 'node:path'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { isBotAgent, type Bot } from '../../shared/bot-types'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import {
  botRequiresProviderBinding,
  normalizeBotExecutionConfig
} from '../../shared/bots/bot-provider-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotProviderCredentialStore } from './bot-provider-credentials'
import type { BotProviderLaunchPlan } from './bot-provider-launch-env'
import { resolveBotExecutionContext } from './bot-provider-resolver'
import type { BotProviderStore } from './bot-provider-store'
import { isWorkerSessionForProviderBinding } from './bot-provider-worker-lineage'

export {
  createOrchestrationWorkerLineageLookup,
  type WorkerBotLineageLookup,
  type WorkerLineageResolution
} from './bot-provider-worker-lineage'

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

function hasHostLaunchedAccountEvidence(record: SessionRecordForProvider): boolean {
  if (
    record.launchedAccount &&
    !isBotProviderIsolatedConfigPath(readNestedHomePath(record.launchedAccount))
  ) {
    return true
  }
  if (
    record.acquiredAccount &&
    !isBotProviderIsolatedConfigPath(readNestedHomePath(record.acquiredAccount))
  ) {
    return true
  }
  return false
}

function hasPriorHostAuthEvidence(record: SessionRecordForProvider): boolean {
  if (hasHostLaunchedAccountEvidence(record)) {
    return true
  }
  return (
    Array.isArray(record.providerHandleChain) &&
    record.providerHandleChain.length > 0 &&
    !isBotProviderIsolatedRecord(record)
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
    return !isBotProviderIsolatedRecord(record)
  }
  if (record.location.workspaceId !== folderWorkspaceKey(bot.folderWorkspaceId)) {
    return false
  }
  return !hasPriorHostAuthEvidence(record)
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

/** Resolves a BotProviderLaunchPlan for direct Bot home sessions (Home/Automation/Retry/Resume). Phase 1 provider Bots do not dispatch Workers. */
export function createBotProviderSessionResolver(deps: {
  getBots: () => readonly Bot[]
  providerStore: BotProviderStore
  credentialStore: BotProviderCredentialStore
  isolatedConfigRoot?: string
  getOrchestrationDb?: () => OrchestrationDb | null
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
      if (previouslyIsolated) {
        throw new BotProviderError(
          'missing_provider_config',
          `Session "${record.sessionId}" was previously bound to an isolated Bot provider profile; refusing to resume it under host default authentication.`,
          { executionHostId: record.location.executionHostId }
        )
      }
      return null
    }

    // Worker sessions must never inherit a Provider Bot's credentials merely by landing in its home workspace.
    if (
      isWorkerSessionForProviderBinding(
        record.sessionId,
        record.location.executionHostId,
        deps.getOrchestrationDb
      )
    ) {
      if (previouslyIsolated) {
        throw new BotProviderError(
          'missing_provider_config',
          `Worker session "${record.sessionId}" was previously bound to an isolated Bot provider profile; refusing to fall back to host default authentication.`,
          { executionHostId: record.location.executionHostId }
        )
      }
      return null
    }

    if (hasPriorHostAuthEvidence(record)) {
      throw new BotProviderError(
        'incompatible_provider_adapter',
        `Session "${record.sessionId}" has prior host-authenticated history; refusing to launch it with Bot "${bot.name}"'s independent provider credentials.`,
        { executionHostId: record.location.executionHostId }
      )
    }

    if (!isBotAgent(record.provider)) {
      throw new BotProviderError(
        'incompatible_provider_adapter',
        `Session agent "${record.provider}" is incompatible with independent Bot provider execution.`,
        { executionHostId: record.location.executionHostId }
      )
    }
    const effectiveAgent = record.provider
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
