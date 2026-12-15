import type { ClaudeProfileRouter } from './claude-profile-router'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import { isDirectory } from '../claude-profile-homes'
import { claudeProfileMissing } from './claude-profile-launch-errors'
import type { ResolvedLaunchAccount } from '../../../../shared/agent-accounts/launch-account-ref'

/** Usage reads use the same login route as account launches. */
export function claudeAccountUsagePreparation(
  router: Pick<ClaudeProfileRouter, 'coveredBySystemDefault' | 'systemDefaultHome' | 'accountHome'>,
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
  return {
    configDir: home,
    envPatch: { CLAUDE_CONFIG_DIR: home },
    provenance: `profile:${accountId}`,
    readingAccount: { accountId, runtime: 'host', wslDistro: null }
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
  router: Pick<ClaudeProfileRouter, 'systemDefaultHome' | 'launchEnv'>,
  profile: ClaudeProfileDescriptor | null,
  home: string | null
): ClaudeRuntimeAuthPreparation {
  return {
    configDir: home ?? router.systemDefaultHome(),
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch: router.launchEnv(home),
    provenance: home ? `profile:${profile?.accountId}` : 'system',
    readingAccount: {
      accountId: home && profile ? profile.accountId : null,
      runtime: 'host',
      wslDistro: null
    }
  }
}

/** The profile's folder, which must exist when the profile has one. */
export function claudeExistingProfileHome(profile: ClaudeProfileDescriptor | null): string | null {
  const home = profile?.home ?? null
  if (home !== null && !isDirectory(home)) {
    throw claudeProfileMissing()
  }
  return home
}

/** The profile a requested account launches under; null runs the System default. */
export function claudeRequestedProfile(
  router: Pick<ClaudeProfileRouter, 'coveredBySystemDefault'>,
  describe: (accountId: string) => ClaudeProfileDescriptor,
  requested: ResolvedLaunchAccount
): ClaudeProfileDescriptor | null {
  return requested.kind === 'managed' && !router.coveredBySystemDefault(requested.accountId)
    ? describe(requested.accountId)
    : null
}
