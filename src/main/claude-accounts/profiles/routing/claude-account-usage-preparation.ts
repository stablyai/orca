import type { ClaudeProfileRouter } from './claude-profile-router'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import { CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-sign-in-link'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { isClaudeFolderLoginForAccount } from '../../selection/observed-claude-managed-login'
import {
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync
} from '../../sign-in/claude-account-folder'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeAccountSelectionTarget } from '../../selection/runtime-selection'
import { wslClaudeProfilePointer } from '../wsl/claude-profile-wsl-paths'

/** Non-blocking mismatch check for active rate-limit fetches. */
export async function isClaudeAccountFolderMismatchedAsync(
  router: Pick<ClaudeProfileRouter, 'savedAccount' | 'savedAccounts' | 'accountHome' | 'userHome'>,
  accountId: string
): Promise<boolean> {
  const saved = router.savedAccount(accountId)
  if (!saved) {
    return false
  }
  const stateFile = await claudeStateFileAsync(router.accountHome(accountId), router.userHome)
  const login = await readClaudeFolderLoginAsync(stateFile)
  return Boolean(login && !isClaudeFolderLoginForAccount(router.savedAccounts(), saved, login))
}

/** Usage reads use the same login route as account launches; reads accountLogin at most once. */
export function claudeAccountUsagePreparation(
  router: Pick<
    ClaudeProfileRouter,
    | 'savedAccount'
    | 'savedAccounts'
    | 'accountLogin'
    | 'systemDefaultLogin'
    | 'systemDefaultHome'
    | 'accountHome'
    | 'configDirs'
  >,
  accountId: string
): ClaudeRuntimeAuthPreparation {
  const systemResult = (): ClaudeRuntimeAuthPreparation => {
    // Setting CLAUDE_CONFIG_DIR for System default changes its Keychain identity; a chosen folder means to.
    const chosen = router.configDirs.chosen(null)
    return {
      configDir: router.systemDefaultHome(),
      envPatch: chosen ? { CLAUDE_CONFIG_DIR: chosen } : {},
      provenance: 'system',
      // An email-only login match is not proof this is the saved account's own reading.
      readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
    }
  }
  if (accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS.claude) {
    return systemResult()
  }
  const saved = router.savedAccount(accountId)
  const login = router.accountLogin(accountId)
  if (!login) {
    const systemDefault = saved ? router.systemDefaultLogin() : null
    if (saved && systemDefault && isSameClaudeLogin(saved, systemDefault)) {
      return systemResult()
    }
  }
  const home = router.accountHome(accountId)
  if (saved && login && !isClaudeFolderLoginForAccount(router.savedAccounts(), saved, login)) {
    return {
      configDir: home,
      envPatch: {},
      provenance: 'profile:unavailable',
      usageError: CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE
    }
  }
  return {
    configDir: home,
    envPatch: { CLAUDE_CONFIG_DIR: home },
    provenance: `profile:${accountId}`,
    readingAccount: { accountId, runtime: 'host', wslDistro: null }
  }
}

export function claudeHostLaunchEnv(
  pointerPath: string,
  routedHome: string | null,
  /** The folder chosen for System default in Settings. */
  systemDefaultConfigDir?: string
): ClaudeEnvPatch {
  if (routedHome) {
    return {
      [CLAUDE_PROFILE_POINTER_ENV]: pointerPath,
      CLAUDE_CONFIG_DIR: routedHome,
      [CLAUDE_INJECTED_CONFIG_DIR_ENV]: routedHome
    }
  }
  // Without a chosen folder, preserve the user's inherited CLAUDE_CONFIG_DIR for System default.
  // A chosen one is the user's own value, so it is not marked as injected.
  return systemDefaultConfigDir
    ? {
        [CLAUDE_PROFILE_POINTER_ENV]: pointerPath,
        CLAUDE_CONFIG_DIR: systemDefaultConfigDir,
        [CLAUDE_USER_CONFIG_DIR_ENV]: systemDefaultConfigDir
      }
    : { [CLAUDE_PROFILE_POINTER_ENV]: pointerPath }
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

/** A broken account selection must not prevent opening a terminal. */
export function claudeHostTerminalEnv(args: {
  dataRoot: string
  pointerPath: string
  envResolved: boolean
  target?: ClaudeAccountSelectionTarget
  baseEnv: () => ClaudeEnvPatch
  writePointer: () => boolean
  routedProfile: () => ClaudeProfileDescriptor | null
  setUpInBackground: (profile: ClaudeProfileDescriptor) => void
  launchEnv: () => ClaudeEnvPatch
}): ClaudeEnvPatch {
  if (args.target?.runtime === 'wsl') {
    return { [CLAUDE_PROFILE_POINTER_ENV]: `~/${wslClaudeProfilePointer(args.dataRoot)}` }
  }
  const base = args.baseEnv()
  if (!args.envResolved) {
    return base
  }
  try {
    args.writePointer()
    const profile = args.routedProfile()
    if (profile) {
      args.setUpInBackground(profile)
    }
    return { ...base, ...args.launchEnv() }
  } catch {
    return base
  }
}
