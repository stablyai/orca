import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { BotProviderError } from '../../../../shared/bots/bot-provider-errors'
import {
  claudeChatEntrypointEnv,
  withoutClaudeChatEntrypoint
} from '../../../../shared/agent-launch/startup/claude-chat-entrypoint'
import { buildClaudeChildProcessEnv } from '../../child-process/claude-child-process-environment'
import { withoutRejectedClaudeApiKey } from '../../configuration/claude-rejected-api-key'
import { claudeConfigDirEnvPatch, withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
import {
  CLAUDE_PROVIDER_CONFLICTING_ENV_PREFIXES,
  applyBotProviderLaunchEnv,
  ensureBotProviderIsolatedConfigDir,
  type BotProviderLaunchPlan
} from '../../../bots/bot-provider-launch-env'
import type { ClaudeRelayBotProviderBinding } from '../../relay/claude-relay-kept-mode'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import type { ClaudeStreamJsonLaunch } from '../../claude-stream-json-connection'
import { prepareClaudeLaunchAccount, withClaudeLaunchAccountPin } from './claude-launch-account'
import type { ClaudeStructuredLaunch } from './claude-structured-launch-types'

export type PreparedClaudeLaunchAccount = {
  accountRecipe: ClaudeAccountRecipe
  effectiveBaseEnv: Record<string, string>
  effectiveRecordHome: string
  launchHome: string
  launchEnv: Record<string, string>
  inheritedEnvToDelete: readonly string[]
}

export function resolveClaudeProbeEnvWithProvider(
  providerPlan: BotProviderLaunchPlan | null,
  router: ClaudeProfileRouter | undefined,
  probeEnv: Record<string, string>,
  recordHome: string
): Promise<Record<string, string>> {
  if (providerPlan) {
    const cleanProbeEnv = withoutClaudeChatEntrypoint(probeEnv, process.platform)
    return Promise.resolve({
      ...cleanProbeEnv,
      ...claudeConfigDirEnvPatch(providerPlan.isolatedConfigDir, { env: cleanProbeEnv })
    })
  }
  return withClaudeLaunchAccountPin(router, probeEnv, recordHome)
}

export async function prepareClaudeAccountWithProvider(
  providerPlan: BotProviderLaunchPlan | null,
  router: ClaudeProfileRouter | undefined,
  baseEnv: Record<string, string>,
  recordHome: string,
  refusedEnvToDelete: readonly string[]
): Promise<PreparedClaudeLaunchAccount> {
  const accountRecipe: ClaudeAccountRecipe = providerPlan
    ? {
        route: 'system',
        home: providerPlan.isolatedConfigDir,
        configDir: providerPlan.isolatedConfigDir
      }
    : await prepareClaudeLaunchAccount(router, baseEnv, recordHome)
  if (providerPlan) {
    await ensureBotProviderIsolatedConfigDir(providerPlan.isolatedConfigDir)
  }
  const effectiveBaseEnv = providerPlan ? applyBotProviderLaunchEnv(baseEnv, providerPlan) : baseEnv
  const effectiveRecordHome = providerPlan ? providerPlan.isolatedConfigDir : recordHome
  const launchHome = accountRecipe.home
  const launchEnv = {
    ...effectiveBaseEnv,
    ...claudeConfigDirEnvPatch(launchHome, { env: effectiveBaseEnv })
  }
  // Downstream child env builders apply envToDelete after overlaying launch.env; never delete injected keys.
  const injectedKeys = providerPlan ? new Set(Object.keys(providerPlan.envToInject)) : null
  const inheritedEnvToDelete = providerPlan
    ? [
        ...new Set([
          ...refusedEnvToDelete,
          ...providerPlan.envToDelete.filter((key) => !injectedKeys?.has(key))
        ])
      ]
    : refusedEnvToDelete
  return {
    accountRecipe,
    effectiveBaseEnv,
    effectiveRecordHome,
    launchHome,
    launchEnv,
    inheritedEnvToDelete
  }
}

export function resolveClaudeBotProviderBinding(
  providerPlan: BotProviderLaunchPlan | null
): ClaudeRelayBotProviderBinding {
  if (!providerPlan) {
    return { authMode: 'host_default' }
  }
  const { resolvedProviderId, configVersion, executionHostId } = providerPlan.context
  if (
    !resolvedProviderId ||
    configVersion === null ||
    !Number.isInteger(configVersion) ||
    configVersion <= 0
  ) {
    throw new BotProviderError(
      'missing_provider_config',
      'Provider launch plan is missing a valid providerId or configVersion; refusing to fall back to host_default binding.',
      { ...(resolvedProviderId ? { providerId: resolvedProviderId } : {}), executionHostId }
    )
  }
  return { authMode: 'provider', providerId: resolvedProviderId, configVersion }
}

export function claudeLaunchProviderEnvPrefixes(
  binding: ClaudeRelayBotProviderBinding | undefined
): readonly string[] | undefined {
  return binding?.authMode === 'provider' ? CLAUDE_PROVIDER_CONFLICTING_ENV_PREFIXES : undefined
}

function hasAnthropicApiKey(env: Record<string, string>, platform: NodeJS.Platform): boolean {
  return Object.entries(env).some(([key, value]) => {
    const matches =
      platform === 'win32' ? key.toUpperCase() === 'ANTHROPIC_API_KEY' : key === 'ANTHROPIC_API_KEY'
    return matches && value.trim().length > 0
  })
}

export async function resolveClaudeStreamJsonChildEnv(
  launch: Pick<
    ClaudeStreamJsonLaunch,
    'env' | 'envToDelete' | 'botProviderBinding' | 'omitClaudeEntrypoint'
  >
): Promise<Record<string, string>> {
  const builtEnv = buildClaudeChildProcessEnv(launch.env, {
    inheritedEnv: withoutInheritedClaudeConfigDir(process.env),
    envToDelete: launch.envToDelete,
    envPrefixesToDelete: claudeLaunchProviderEnvPrefixes(launch.botProviderBinding)
  })
  const providerBinding =
    launch.botProviderBinding?.authMode === 'provider' ? launch.botProviderBinding : null
  if (providerBinding && !hasAnthropicApiKey(builtEnv, process.platform)) {
    throw new BotProviderError(
      'missing_credential',
      'Provider launch environment is missing ANTHROPIC_API_KEY; refusing to launch or fall back to host login.',
      { providerId: providerBinding.providerId }
    )
  }
  const env = await withoutRejectedClaudeApiKey(builtEnv)
  if (providerBinding && !hasAnthropicApiKey(env, process.platform)) {
    throw new BotProviderError(
      'auth_failed',
      'Provider API key was rejected in Claude configuration (customApiKeyResponses.rejected); refusing to launch without ANTHROPIC_API_KEY or fall back to host login.',
      { providerId: providerBinding.providerId }
    )
  }
  return claudeChatEntrypointEnv(env, process.platform, launch.omitClaudeEntrypoint)
}

export function claudeLaunchProviderSecrets(
  launch: Pick<ClaudeStreamJsonLaunch, 'botProviderBinding' | 'env'>
): readonly string[] {
  const apiKey =
    launch.botProviderBinding?.authMode === 'provider' ? launch.env?.ANTHROPIC_API_KEY : undefined
  return apiKey ? [apiKey] : []
}

export function toClaudeStreamJsonLaunch(
  launch: Pick<
    ClaudeStructuredLaunch,
    | 'pathToClaudeCodeExecutable'
    | 'prefixArgs'
    | 'options'
    | 'cwd'
    | 'env'
    | 'claudeConfigDir'
    | 'envToDelete'
    | 'omitClaudeEntrypoint'
    | 'botProviderBinding'
  >
): ClaudeStreamJsonLaunch {
  return {
    pathToClaudeCodeExecutable: launch.pathToClaudeCodeExecutable,
    prefixArgs: launch.prefixArgs,
    options: launch.options,
    cwd: launch.cwd,
    env: {
      ...launch.env,
      ...claudeConfigDirEnvPatch(launch.claudeConfigDir, { env: launch.env })
    },
    ...(launch.envToDelete ? { envToDelete: launch.envToDelete } : {}),
    ...(launch.omitClaudeEntrypoint ? { omitClaudeEntrypoint: true as const } : {}),
    ...(launch.botProviderBinding ? { botProviderBinding: launch.botProviderBinding } : {})
  }
}
