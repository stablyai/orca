import { lstat } from 'node:fs/promises'
import type { ClaudeProfileRouter } from './claude-profile-router'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import { claudeProfileMissing, claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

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

function sameClaudeHostAccount(
  before: ClaudeManagedAccount,
  after: ClaudeManagedAccount | undefined
): boolean {
  return (
    after !== undefined &&
    after.managedAuthRuntime !== 'wsl' &&
    after.id === before.id &&
    after.email === before.email &&
    after.managedAuthPath === before.managedAuthPath &&
    (after.organizationUuid ?? null) === (before.organizationUuid ?? null) &&
    after.createdAt === before.createdAt &&
    after.lastAuthenticatedAt === before.lastAuthenticatedAt
  )
}

function claudeSystemLaunchPreparation(systemDefaultHome: string): ClaudeRuntimeAuthPreparation {
  return {
    configDir: systemDefaultHome,
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch: {},
    provenance: 'system',
    readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
  }
}

/** Prepare one explicit host Claude target without writing selected-host. */
export async function claudeAccountLaunchPreparation(
  router: Pick<
    ClaudeProfileRouter,
    | 'accountLogin'
    | 'coveredBySystemDefault'
    | 'prepareAccount'
    | 'savedAccount'
    | 'systemDefaultHome'
  >,
  accountId: string | null,
  envReady: Promise<unknown>
): Promise<ClaudeRuntimeAuthPreparation> {
  if (accountId === null) {
    await envReady
    return claudeSystemLaunchPreparation(router.systemDefaultHome())
  }
  const savedBefore =
    accountId.length > 0 && accountId.trim() === accountId
      ? router.savedAccount(accountId)
      : undefined
  if (!savedBefore || savedBefore.managedAuthRuntime === 'wsl') {
    throw claudeProfileMissing()
  }
  if (!router.accountLogin(accountId)) {
    await envReady
  }
  if (!sameClaudeHostAccount(savedBefore, router.savedAccount(accountId))) {
    throw claudeProfileMissing()
  }
  if (router.coveredBySystemDefault(accountId)) {
    return claudeSystemLaunchPreparation(router.systemDefaultHome())
  }
  let home: string
  try {
    home = await router.prepareAccount(accountId)
  } catch (error) {
    throw isAgentSessionPreSpawnError(error) ? error : claudeProfileSetupFailed()
  }
  if (
    !sameClaudeHostAccount(savedBefore, router.savedAccount(accountId)) ||
    !(await lstat(home).catch(() => null))?.isDirectory()
  ) {
    throw claudeProfileMissing()
  }
  return {
    configDir: home,
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch: { CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home },
    provenance: `profile:${accountId}`,
    readingAccount: { accountId, runtime: 'host', wslDistro: null }
  }
}
