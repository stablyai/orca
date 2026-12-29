import { stat } from 'node:fs/promises'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import { applyAgentCopyById, findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import {
  acquiredAgentSessionAccount,
  type ClaudeAccountRecipe
} from '#shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { agentSessionOwnerObservationIsLive } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { getManagedAccountDisplayName } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type { AgentSessionUsageAccount } from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import { requireLegacyAgentSessionAccountHome } from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getObservedAccountUsage } from '../../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { normalizeRuntimePathForLocalPlatform } from '../../../../../../shared/file-access/cross-platform-path'
import { nativeChatShellEnvironmentPolicy } from '../../../../../../shared/native-chat/settings/native-chat-shell-environment'
import type { ClaudeProfileRouter } from '../../../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeCopyAccountEnv } from '../../../../../claude-accounts/profiles/routing/claude-copy-account-env'
import { getClaudeProfileRouter } from '../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { withoutEndlessClaudeWait } from '../../../../../claude-accounts/runtime-auth/claude-saved-login-use'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../../../../claude-accounts/sign-in/claude-account-folder'
import { buildClaudeChildProcessEnv } from '../../../../../claude/child-process/claude-child-process-environment'
import {
  defaultClaudeConfigDir,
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

function sameHome(left: string, right: string): boolean {
  return (
    normalizeRuntimePathForLocalPlatform(left, process.platform) ===
    normalizeRuntimePathForLocalPlatform(right, process.platform)
  )
}

/** The login a copy brings itself, which wins over the selected account at its next start. */
function copyLogin({ record, runtime }: Parameters<SessionAccountUsageReader>[0]) {
  // A chat moved here from another agent keeps that agent's copy, which this launch does not use.
  const copyId = agentCopyForAgent(record.agentCopy, 'claude')
  const env = copyId
    ? findAgentCopy(runtime.parts.host.requireStore().getSettings(), copyId)?.env
    : undefined
  const accountEnv = claudeCopyAccountEnv(env, undefined)
  if (!accountEnv) {
    return undefined
  }
  const home = defaultClaudeConfigDir(accountEnv)
  return {
    recipe: { route: 'system' as const, home, configDir: home },
    hasToken: Boolean(readEnvironmentVariable(accountEnv, 'CLAUDE_CODE_OAUTH_TOKEN'))
  }
}

export const readClaudeAccountUsage: SessionAccountUsageReader = async (request) => {
  const { store } = request.host.deps
  const liveAccount = () => {
    const record = store.getRecord(request.record.sessionId)
    // A stopped chat retains its last launch receipt.
    return record && agentSessionOwnerObservationIsLive(record.lease)
      ? acquiredAgentSessionAccount(record, store.hostId)
      : null
  }
  const running = liveAccount()
  const own = copyLogin(request)
  const usesToken = own?.hasToken === true && running?.recipe.route !== 'managed'
  const result = await readUsage(request, running?.recipe ?? own?.recipe, usesToken)
  return liveAccount()?.spawnToken === running?.spawnToken ? result : { status: 'failed' }
}

async function readUsage(
  { record, runtime, signal }: Parameters<SessionAccountUsageReader>[0],
  running: ClaudeAccountRecipe | undefined,
  usesToken: boolean
): ReturnType<SessionAccountUsageReader> {
  const settings = applyAgentCopyById(
    runtime.parts.host.requireStore().getSettings(),
    record.agentCopy
  )
  const inherited = await createStructuredAgentEnvironmentResolvers({
    prewarm: false,
    resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(settings)
  }).resolveBaseEnvironment(true)
  const env = overlayEnvironmentVariables(
    withoutInheritedClaudeConfigDir(inherited),
    structuredAgentSettingsEnv('claude', settings),
    process.platform
  )
  // A bare token names no account, and the folder's own login is not the one in use.
  const tokenUsage = {
    status: 'ok' as const,
    account: { kind: 'unknown' as const },
    rateLimits: makeClaudeUsageResult('unavailable', null, {})
  }
  const router = getClaudeProfileRouter()
  if (!router) {
    if (usesToken) {
      return tokenUsage
    }
    const home =
      record.agentCopy && running
        ? running.home
        : requireLegacyAgentSessionAccountHome(record.accountHome).path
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
  const profile = await usageProfile(router, settings, env, running)
  if (!profile) {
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
  // Claude bills an API key or gateway before it uses a token, so only now is the token the login.
  if (usesToken) {
    return tokenUsage
  }
  const { authPreparation, login, readLogin } = profile
  let { account } = profile
  const cache = runtime.parts.host.accounts.usageRateLimits()?.cachedAccountUsage('claude')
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
  if (settings.claudeOAuthUsageEnabled === false) {
    return { status: 'ok', account, rateLimits: known ?? claudeOAuthUsageDisabledResult() }
  }
  const limits = await fetchActiveClaudeRateLimits({
    authPreparation,
    explicit: true,
    networkProxySettings: settings,
    signal
  })
  if (readLogin) {
    const current = await readLogin()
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
  const settled = withoutEndlessClaudeWait(limits)
  const keepsKnown =
    fallback && (settled === limits || known?.usageMetadata?.source === 'live-session')
  return { status: 'ok', account, rateLimits: keepsKnown && known ? known : settled }
}

async function usageProfile(
  router: ClaudeProfileRouter,
  settings: Partial<Pick<GlobalSettings, 'claudeManagedAccounts' | 'managedAccountDisplayNames'>>,
  env: Record<string, string>,
  running: ClaudeAccountRecipe | undefined
) {
  let id = running?.route === 'managed' ? running.accountId : router.selectedProfile()?.accountId
  let preparation = id ? router.accountUsagePreparation(id) : router.preparation()
  let configDir = claudeLaunchDestinationHome(preparation, env, preparation.configDir)
  // A selected profile can itself use System default. Keep its label when the homes match.
  if (running?.route === 'system' && !sameHome(running.home, configDir)) {
    id = undefined
    preparation = router.accountUsagePreparation(HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)
    configDir = running.home
  }
  const custom = !sameHome(configDir, preparation.configDir)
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
    return null
  }
  const readLogin = () => (custom ? folderLogin(configDir) : router.systemDefaultLoginAsync())
  const checkLogin = authPreparation.provenance === 'system' || custom
  const login = checkLogin ? await readLogin() : null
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
  return { account, authPreparation, login, readLogin: checkLogin ? readLogin : null }
}
