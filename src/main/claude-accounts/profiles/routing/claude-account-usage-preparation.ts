import type { ClaudeProfileRouter } from './claude-profile-router'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { isSameClaudeLogin } from '../../sign-in/claude-account-folder'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'

/** Usage reads use the same login route as account launches. */
export function claudeAccountUsagePreparation(
  router: Pick<
    ClaudeProfileRouter,
    'coveredBySystemDefault' | 'systemDefaultHome' | 'accountHome' | 'accountLogin' | 'savedAccount'
  >,
  accountId: string
): ClaudeRuntimeAuthPreparation {
  if (
    accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS.claude ||
    router.coveredBySystemDefault(accountId)
  ) {
    // Setting CLAUDE_CONFIG_DIR for System default changes its Keychain identity.
    return {
      configDir: router.systemDefaultHome(),
      envPatch: {},
      provenance: 'system',
      // An email-only login match is not proof this is the saved account's own reading.
      readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
    }
  }
  const home = router.accountHome(accountId)
  const saved = router.savedAccount(accountId)
  const login = router.accountLogin(accountId)
  return {
    configDir: home,
    envPatch: { CLAUDE_CONFIG_DIR: home },
    provenance: `profile:${accountId}`,
    readingAccount: { accountId, runtime: 'host', wslDistro: null },
    // A folder now holding another login would cache that login's usage under this account; it
    // reads again once the folder signs in as the saved account.
    ...(saved && login && !isSameClaudeLogin(saved, login)
      ? { usageError: 'Sign in again to use this account.' }
      : {})
  }
}

export function claudeHostLaunchEnv(
  pointerPath: string,
  routedHome: string | null
): ClaudeEnvPatch {
  return {
    [CLAUDE_PROFILE_POINTER_ENV]: pointerPath,
    // Preserve the user's inherited CLAUDE_CONFIG_DIR for System default.
    ...(routedHome
      ? { CLAUDE_CONFIG_DIR: routedHome, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: routedHome }
      : {})
  }
}

export function claudeHostLaunchPreparation(
  router: Pick<ClaudeProfileRouter, 'routedHome' | 'systemDefaultHome' | 'launchEnv'>,
  profile: ClaudeProfileDescriptor | null
): ClaudeRuntimeAuthPreparation {
  const home = router.routedHome()
  return {
    configDir: home ?? router.systemDefaultHome(),
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch: router.launchEnv(),
    provenance: home ? `profile:${profile?.accountId}` : 'system',
    readingAccount: {
      accountId: home && profile ? profile.accountId : null,
      runtime: 'host',
      wslDistro: null
    }
  }
}
