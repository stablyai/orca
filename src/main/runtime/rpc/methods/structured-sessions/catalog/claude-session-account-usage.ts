import { stat } from 'node:fs/promises'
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
import { buildClaudeChildProcessEnv } from '../../../../../claude/child-process/claude-child-process-environment'
import {
  withoutInheritedClaudeConfigDir,
  withClaudeConfigDirEnv
} from '../../../../../claude/structured/launch/claude-config-dir-pin'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../../../shared/shell/launch/environment-overlay'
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

async function folderLogin(dir: string | undefined) {
  return readClaudeFolderLoginAsync(await claudeStateFileAsync(dir))
}

export const readClaudeAccountUsage: SessionAccountUsageReader = async ({
  record,
  runtime,
  signal
}) => {
  const store = runtime.requireStore()
  const settings = store.getSettings()
  const isOAuthUsageEnabled = () => store.getSettings().claudeOAuthUsageEnabled !== false
  const inherited = await createStructuredAgentEnvironmentResolvers({
    prewarm: false,
    resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(settings)
  }).resolveBaseEnvironment(true)
  const env = overlayEnvironmentVariables(
    withoutInheritedClaudeConfigDir(inherited),
    structuredAgentSettingsEnv('claude', settings),
    process.platform
  )
  const router = getClaudeProfileRouter()
  if (!router) {
    const home = requireLegacyAgentSessionAccountHome(record.accountHome).path
    const guestEnv = withClaudeConfigDirEnv(env, home)
    const email = (
      await folderLogin(readEnvironmentVariable(guestEnv, 'CLAUDE_CONFIG_DIR', process.platform))
    )?.email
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
  const accountDir = authPreparation.envPatch.CLAUDE_CONFIG_DIR ?? router.userConfigDir()
  const childEnv = buildClaudeChildProcessEnv(
    accountDir ? withClaudeConfigDirEnv(env, accountDir) : env,
    { inheritedEnv: withoutInheritedClaudeConfigDir(process.env) }
  )
  if (await claudeUsesNonSubscriptionAuth(configDir, childEnv)) {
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
  const readLogin = () => (custom ? folderLogin(configDir) : router.systemDefaultLoginAsync())
  const login = authPreparation.provenance === 'system' || custom ? await readLogin() : null
  let account: AgentSessionUsageAccount
  if (id && !custom) {
    const email =
      settings.claudeManagedAccounts?.find((a) => a.id === id)?.email ||
      router.accountLogin(id)?.email ||
      login?.email
    account = {
      kind: 'managed',
      email: email ?? '',
      displayName: getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'claude', id)
    }
  } else {
    account = { kind: custom ? 'shared' : 'system', email: login?.email }
  }
  const readKnownUsage = async () => {
    const cache = runtime.getUsageRateLimits()?.cachedAccountUsage('claude')
    const live =
      cache && authPreparation.readingAccount
        ? getObservedAccountUsage(cache, authPreparation.readingAccount)
        : null
    let known = live?.status === 'ok' ? live : null
    // System default is a reusable slot. A newer login file invalidates attribution.
    if (known && authPreparation.readingAccount?.accountId === null) {
      const file = await claudeStateFileAsync(router.userConfigDir(), router.userHome)
      const revision = await stat(file).catch(() => null)
      if (!login || !revision || Math.max(revision.mtimeMs, revision.ctimeMs) >= known.updatedAt) {
        known = null
      }
    }
    return known
  }
  const disabledFallback = async () => ({
    status: 'ok' as const,
    account,
    rateLimits: (await readKnownUsage()) ?? claudeOAuthUsageDisabledResult()
  })
  if (!isOAuthUsageEnabled()) {
    return disabledFallback()
  }
  const disableAbort = new AbortController()
  const unsubscribe = store.onSettingsChanged?.((updates, next) => {
    if (
      updates.claudeOAuthUsageEnabled === false ||
      next?.claudeOAuthUsageEnabled === false ||
      !isOAuthUsageEnabled()
    ) {
      disableAbort.abort()
    }
  })
  let limits
  try {
    if (!isOAuthUsageEnabled()) {
      return await disabledFallback()
    }
    limits = await fetchActiveClaudeRateLimits({
      authPreparation,
      includeResetGrants: false,
      explicit: true,
      networkProxySettings: store.getSettings(),
      signal: AbortSignal.any([signal, disableAbort.signal])
    })
  } catch (error) {
    if (disableAbort.signal.aborted || !isOAuthUsageEnabled()) {
      return await disabledFallback()
    }
    throw error
  } finally {
    unsubscribe?.()
  }
  if (disableAbort.signal.aborted || !isOAuthUsageEnabled()) {
    return disabledFallback()
  }
  if (authPreparation.provenance === 'system' || custom) {
    const current = await readLogin()
    if (!isOAuthUsageEnabled()) {
      return disabledFallback()
    }
    if (current?.email !== login?.email || current?.organizationUuid !== login?.organizationUuid) {
      return { status: 'failed' }
    }
  }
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
  const known = fallback ? await readKnownUsage() : null
  if (!isOAuthUsageEnabled()) {
    return disabledFallback()
  }
  return { status: 'ok', account, rateLimits: fallback && known ? known : limits }
}
