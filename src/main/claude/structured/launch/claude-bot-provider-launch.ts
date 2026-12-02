import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { withoutClaudeChatEntrypoint } from '../../../../shared/agent-launch/startup/claude-chat-entrypoint'
import {
  applyBotProviderLaunchEnv,
  ensureBotProviderIsolatedConfigDir,
  type BotProviderLaunchPlan
} from '../../../bots/bot-provider-launch-env'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import type { ClaudeStreamJsonLaunch } from '../../claude-stream-json-connection'
import { claudeConfigDirEnvPatch } from './claude-config-dir-pin'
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
