import { getManagedAccountDisplayName } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type { AgentSessionUsageAccount } from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import { requireLegacyAgentSessionAccountHome } from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getObservedAccountUsage } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { normalizeRuntimePathForLocalPlatform } from '../../../../../../shared/file-access/cross-platform-path'
import { nativeChatShellEnvironmentPolicy } from '../../../../../../shared/native-chat/settings/native-chat-shell-environment'
import { getClaudeProfileRouter } from '../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../../../../claude-accounts/sign-in/claude-account-folder'
import { withClaudeConfigDirEnv } from '../../../../../claude/structured/launch/claude-config-dir-pin'
import { readEnvironmentVariable } from '../../../../../../shared/shell/launch/environment-overlay'
import { claudeLaunchDestinationHome } from '../../../../../claude/structured/launch/claude-launch-destination-home'
import { fetchActiveClaudeRateLimits } from '../../../../../rate-limits/providers/claude/claude-active-usage-fetch'
import { claudeUsesNonSubscriptionAuth } from '../../../../../rate-limits/providers/claude/claude-non-subscription-auth'
import {
  CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE,
  claudeOAuthUsageDisabledResult,
  makeClaudeUsageResult
} from '../../../../../rate-limits/providers/claude/claude-usage-result'
import { structuredAgentSettingsEnv } from '../../../../agent-session/environment/structured-agent-launch-env'
import { createStructuredAgentEnvironmentResolvers } from '../../../../agent-session/environment/structured-agent-shell-environment'
import type { SessionAccountUsageReader } from './structured-agent-session-account-usage'

async function folderEmail(dir: string | undefined) {
  return (await readClaudeFolderLoginAsync(await claudeStateFileAsync(dir)))?.email
}

export const readClaudeAccountUsage: SessionAccountUsageReader = async ({
  record,
  runtime,
  signal
}) => {
  const settings = runtime.requireStore().getSettings()
  const env = await createStructuredAgentEnvironmentResolvers({
    prewarm: false,
    resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(settings),
    resolveAgentLaunchEnv: (agent) => structuredAgentSettingsEnv(agent, settings)
  }).resolveAgentEnvironment('claude', true)
  const router = getClaudeProfileRouter()
  if (!router) {
    const home = requireLegacyAgentSessionAccountHome(record.accountHome).path
    const guestEnv = withClaudeConfigDirEnv(env, home)
    const email = await folderEmail(
      readEnvironmentVariable(guestEnv, 'CLAUDE_CONFIG_DIR', process.platform)
    )
    return {
      status: 'ok',
      account: email ? { kind: 'shared', email } : { kind: 'unknown', reason: 'unreadable' },
      rateLimits: makeClaudeUsageResult('unavailable', null, {})
    }
  }
  const id = router.selectedProfile()?.accountId
  const preparation = id ? router.accountUsagePreparation(id) : router.preparation()
  const configDir = claudeLaunchDestinationHome(preparation, env, preparation.configDir)
  const custom =
    normalizeRuntimePathForLocalPlatform(configDir, process.platform) !==
    normalizeRuntimePathForLocalPlatform(preparation.configDir, process.platform)
  const authPreparation = custom
    ? {
        configDir,
        envPatch: { CLAUDE_CONFIG_DIR: configDir },
        provenance: 'custom',
        readingAccount: undefined
      }
    : preparation
  const accountDir = authPreparation.envPatch.CLAUDE_CONFIG_DIR
  if (
    await claudeUsesNonSubscriptionAuth(
      configDir,
      accountDir ? withClaudeConfigDirEnv(env, accountDir) : env
    )
  ) {
    return {
      status: 'ok',
      account: { kind: 'billing', method: 'apiKey' },
      rateLimits: makeClaudeUsageResult('unavailable', CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE, {
        apiKeyBilling: true,
        failureKind: 'usage-unavailable',
        attemptedSources: []
      })
    }
  }
  let account: AgentSessionUsageAccount
  if (id && !custom) {
    const email =
      settings.claudeManagedAccounts?.find((a) => a.id === id)?.email ||
      router.accountLogin(id)?.email ||
      (preparation.provenance === 'system'
        ? (await router.systemDefaultLoginAsync())?.email
        : undefined)
    account = {
      kind: 'managed',
      email: email ?? '',
      displayName: getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'claude', id)
    }
  } else {
    const email = custom
      ? await folderEmail(configDir)
      : (await router.systemDefaultLoginAsync())?.email
    account = { kind: custom ? 'shared' : 'system', email }
  }
  const cache = runtime.getUsageRateLimits()?.cachedAccountUsage('claude')
  const live =
    cache && authPreparation.readingAccount
      ? getObservedAccountUsage(cache, authPreparation.readingAccount)
      : null
  const known = live?.status === 'ok' ? live : null
  if (settings.claudeOAuthUsageEnabled === false) {
    return { status: 'ok', account, rateLimits: known ?? claudeOAuthUsageDisabledResult() }
  }
  const limits = await fetchActiveClaudeRateLimits({
    authPreparation,
    includeResetGrants: false,
    networkProxySettings: settings,
    signal
  })
  const failure = limits.usageMetadata?.failureKind
  if (
    (account.kind === 'system' || account.kind === 'shared') &&
    !account.email &&
    failure === 'missing-credentials'
  ) {
    account = { kind: 'unknown', reason: 'signedOut' }
  }
  const fallback =
    failure === 'rate-limited' || failure === 'stale-token' || failure === 'missing-scope'
  return { status: 'ok', account, rateLimits: fallback && known ? known : limits }
}
