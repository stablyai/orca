import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import {
  ANTHROPIC_DEFAULT_BASE_URL,
  isAdapterProtocolCompatible,
  isBotAgentCompatibleWithProvider,
  normalizeBotExecutionConfig,
  providerEffectiveBaseUrl,
  validateProviderBaseUrl,
  type BotExecutionContext
} from '../../shared/bots/bot-provider-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  type BotProviderCredentialStore,
  defaultBotProviderStorageRoot
} from './bot-provider-credentials'
import {
  BOT_EXECUTION_RUN_ID_ENV,
  BOT_PROVIDER_CONFIG_VERSION_ENV,
  BOT_PROVIDER_ID_ENV,
  CLAUDE_PROVIDER_CONFLICTING_ENV_VARS,
  type BotProviderLaunchPlan
} from './bot-provider-launch-env'
import type { BotProviderStore } from './bot-provider-store'

export type ResolveBotExecutionInput = {
  bot: Pick<Bot, 'id' | 'agent' | 'launch' | 'execution' | 'hostId'>
  runId: string
  executionHostId?: string
  hostOnline?: boolean
  providerStore: BotProviderStore
  credentialStore: BotProviderCredentialStore
  isolatedConfigRoot?: string
}

export type ResolvedBotExecution = {
  context: BotExecutionContext
  launchPlan: BotProviderLaunchPlan | null
}

function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_')
}

function endpointDirectorySegment(normalizedBaseUrl: string): string {
  return `ep_${createHash('sha256').update(normalizedBaseUrl).digest('hex').slice(0, 16)}`
}

export function defaultBotProviderIsolatedConfigRoot(
  storageRoot: string = defaultBotProviderStorageRoot()
): string {
  return join(storageRoot, 'bot-provider-profiles')
}

/** Resolves an immutable per-run execution snapshot; fails closed in provider mode without fallback. */
export async function resolveBotExecutionContext(
  input: ResolveBotExecutionInput
): Promise<ResolvedBotExecution> {
  const executionHostId = input.executionHostId ?? input.bot.hostId ?? LOCAL_EXECUTION_HOST_ID
  const execution = normalizeBotExecutionConfig(input.bot.execution)

  if (execution.authMode === 'host_default') {
    const context: BotExecutionContext = Object.freeze({
      botId: input.bot.id,
      runId: input.runId,
      executionHostId,
      authMode: 'host_default',
      resolvedProviderId: null,
      adapter: null,
      protocol: null,
      baseUrl: null,
      effectiveModel: input.bot.launch?.model ?? null,
      configVersion: null,
      credentialRef: null
    })
    return { context, launchPlan: null }
  }

  if (execution.authMode === 'provider_invalid') {
    throw new BotProviderError(
      'missing_provider_config',
      `This bot's independent provider configuration is invalid and must be repaired in Bot Settings before running${execution.reason ? ` (${execution.reason})` : ''}.`,
      { executionHostId }
    )
  }

  if (execution.authMode === 'provider_binding_required') {
    throw new BotProviderError(
      'missing_provider_config',
      'This shared or imported bot requires binding an independent API provider and credential on this execution device before running.',
      { executionHostId }
    )
  }

  if (input.hostOnline === false) {
    throw new BotProviderError(
      'host_offline',
      `Execution host "${executionHostId}" is offline; cannot launch provider-backed bot "${input.bot.id}".`,
      { executionHostId, providerId: execution.providerId }
    )
  }

  if (!execution.providerId) {
    throw new BotProviderError(
      'missing_provider_config',
      'Bot is configured for independent provider mode but no provider is selected. Select a provider or switch to host default authentication.',
      { executionHostId }
    )
  }

  const provider = await input.providerStore.get(execution.providerId)
  if (!provider) {
    throw new BotProviderError(
      'missing_provider_config',
      `Configured provider "${execution.providerId}" does not exist or was deleted.`,
      { providerId: execution.providerId, executionHostId }
    )
  }

  if (!isBotAgentCompatibleWithProvider(input.bot.agent, provider.adapter)) {
    throw new BotProviderError(
      'incompatible_provider_adapter',
      `Bot agent "${input.bot.agent}" is incompatible with provider adapter "${provider.adapter}".`,
      { providerId: provider.id, executionHostId }
    )
  }

  if (!isAdapterProtocolCompatible(provider.adapter, provider.protocol)) {
    throw new BotProviderError(
      'incompatible_provider_adapter',
      `Provider protocol "${provider.protocol}" is not supported by adapter "${provider.adapter}".`,
      { providerId: provider.id, executionHostId }
    )
  }

  const effectiveBaseUrl = providerEffectiveBaseUrl(provider)
  const urlCheck = validateProviderBaseUrl(effectiveBaseUrl)
  if (!urlCheck.ok) {
    throw new BotProviderError('invalid_base_url', urlCheck.reason, {
      providerId: provider.id,
      executionHostId
    })
  }
  if (
    urlCheck.normalizedUrl !== ANTHROPIC_DEFAULT_BASE_URL &&
    provider.verifiedBaseUrl !== urlCheck.normalizedUrl
  ) {
    throw new BotProviderError(
      'unverified_base_url',
      `Custom provider endpoint "${urlCheck.normalizedUrl}" has not passed a connection test since it was configured or changed. Run Test connection in Bot Settings before launching.`,
      { providerId: provider.id, executionHostId }
    )
  }

  const apiKey = await input.credentialStore.read({
    providerId: provider.id,
    credentialRef: provider.credentialRef,
    executionHostId
  })

  if (!apiKey) {
    if (executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      throw new BotProviderError(
        'remote_credential_missing',
        `Provider "${provider.displayName}" has no credential bound on execution host "${executionHostId}". Bind the API key on that host before running this bot.`,
        { providerId: provider.id, executionHostId }
      )
    }
    throw new BotProviderError(
      'missing_credential',
      `Provider "${provider.displayName}" is missing a stored API key on this device (or it was revoked/deleted). Configure a key in Bot Settings.`,
      { providerId: provider.id, executionHostId }
    )
  }

  // Precedence in provider mode: explicit Bot model override -> Provider default model.
  const effectiveModel = execution.modelOverride ?? provider.defaultModel ?? null

  const isolatedConfigRoot = input.isolatedConfigRoot ?? defaultBotProviderIsolatedConfigRoot()
  const isolatedConfigDir = join(
    isolatedConfigRoot,
    sanitizeSegment(input.bot.id),
    sanitizeSegment(provider.id),
    endpointDirectorySegment(urlCheck.normalizedUrl)
  )

  const context: BotExecutionContext = Object.freeze({
    botId: input.bot.id,
    runId: input.runId,
    executionHostId,
    authMode: 'provider',
    resolvedProviderId: provider.id,
    adapter: provider.adapter,
    protocol: provider.protocol,
    baseUrl: urlCheck.normalizedUrl,
    effectiveModel,
    configVersion: provider.configVersion,
    credentialRef: provider.credentialRef
  })

  const envToInject: Record<string, string> = {
    ANTHROPIC_API_KEY: apiKey,
    ANTHROPIC_BASE_URL: urlCheck.normalizedUrl,
    CLAUDE_CONFIG_DIR: isolatedConfigDir,
    [BOT_PROVIDER_ID_ENV]: provider.id,
    [BOT_EXECUTION_RUN_ID_ENV]: input.runId,
    [BOT_PROVIDER_CONFIG_VERSION_ENV]: String(provider.configVersion)
  }

  const launchPlan: BotProviderLaunchPlan = Object.freeze({
    context,
    isolatedConfigDir,
    effectiveModel,
    envToDelete: Object.freeze([...CLAUDE_PROVIDER_CONFLICTING_ENV_VARS]),
    envToInject: Object.freeze(envToInject)
  })

  return { context, launchPlan }
}
