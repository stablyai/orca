import type { AccountPinTarget } from '../../../../shared/agent-accounts/agent-account-pin'
import { defaultClaudeConfigDir, claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { applyClaudeLaunchPreparation } from '../../../claude-accounts/runtime-auth/environment'
import { resolveStructuredClaudeAccountHomePath } from '../../../runtime/agent-session/environment/structured-agent-account-home'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { isWslGuestProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import { claudePinnedAccountId } from '../../../claude-accounts/profiles/routing/claude-profile-project-pin'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

/** A WSL host has no local router; its desktop sends the profile pointer for every account choice. */
export async function followsDesktopClaudeSelection(
  overlay: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  return (
    Boolean(overlay?.[CLAUDE_PROFILE_POINTER_ENV]) &&
    env[ORCAD_WSL_HOST_ENV] === '1' &&
    (await isWslGuestProcessAsync(env, platform))
  )
}

/** A launch reads its workspace's pin once: the flag probe and the spawn must run as one account. */
export type ClaudeLaunchPinTarget = AccountPinTarget & { probedPin?: string | null }

export function claudeLaunchPinTarget(
  router: Pick<ClaudeProfileRouter, 'savedAccount'> | undefined,
  worktreeId: string | undefined
): ClaudeLaunchPinTarget {
  return {
    ...(worktreeId ? { worktreeId } : {}),
    probedPin: router ? claudePinnedAccountId(router, { worktreeId }) : null
  }
}

/** The account a launch runs under is its workspace's or project's pin, else the current
 *  selection; the receipt records what it used. */
export async function prepareClaudeLaunchAccount(
  router:
    | Pick<ClaudeProfileRouter, 'prepareLaunch' | 'userConfigDirAsSet' | 'systemDefaultHome'>
    | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  pinTarget?: ClaudeLaunchPinTarget
): Promise<ClaudeAccountRecipe> {
  if (!router) {
    const home = followDesktopSelection ? defaultClaudeConfigDir(env) : recordHome
    return { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
  }
  const preparation = await router.prepareLaunch(pinTarget)
  if (
    pinTarget?.probedPin !== undefined &&
    (preparation.pinnedAccountId ?? null) !== pinTarget.probedPin
  ) {
    // The flags were checked as another account; launching would apply its refusals to this one.
    throw new AgentSessionPreSpawnError(new Error('claude account pin changed during launch'), {
      reason: 'accountSwitchInProgress'
    })
  }
  if (preparation.provenance === 'system' && preparation.pinnedAccountId) {
    pinSystemDefaultConfigDir(router, env)
  }
  // Follow the prepared pin only: rereading it could pair another account's home with this route.
  const home =
    preparation.provenance === 'system' && !preparation.pinnedAccountId
      ? await resolveStructuredClaudeAccountHomePath({
          launchEnv: env,
          wslDistro: null,
          getClaudeConfigDirectory: () => router.systemDefaultHome()
        })
      : preparation.configDir
  applyClaudeLaunchPreparation(env, preparation)
  return preparation.provenance.startsWith('profile:')
    ? { route: 'managed', accountId: preparation.provenance.slice('profile:'.length), home }
    : { route: 'system', home, configDir: env.CLAUDE_CONFIG_DIR ?? null }
}

/** System default holds the pinned login, so a configured launch directory must not override it.
 *  Keep the directory spelled as set: flag refusals are cached by the literal directory. */
function pinSystemDefaultConfigDir(
  router: Pick<ClaudeProfileRouter, 'userConfigDirAsSet'>,
  env: Record<string, string>
): void {
  const userConfigDir = router.userConfigDirAsSet()
  if (userConfigDir) {
    env.CLAUDE_CONFIG_DIR = userConfigDir
  } else {
    delete env.CLAUDE_CONFIG_DIR
  }
}

/** Pins the account a launch would run under now, without preparing its folder: managed settings
 *  can refuse flags per account, so flag checks must ask as that account. */
export async function withClaudeLaunchAccountPin(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection = false,
  pinTarget: ClaudeLaunchPinTarget = {}
): Promise<Record<string, string>> {
  const account = await resolveClaudeLaunchAccount(
    router,
    env,
    recordHome,
    followDesktopSelection,
    pinTarget
  )
  if (router && account.pinnedSystemDefault) {
    // Probe with the directory the spawn will use, so its refusals and this probe share a key.
    const pinned = { ...env }
    pinSystemDefaultConfigDir(router, pinned)
    return pinned
  }
  return { ...env, ...claudeConfigDirEnvPatch(account.home, { env }) }
}

/** The home a launch runs under now: its workspace's or project's pin, else the current selection,
 *  not the record's old home. A pinned account's missing folder refuses: writing there recreates it. */
export async function claudeLaunchAccountHome(
  router: Pick<ClaudeProfileRouter, 'systemDefaultHome' | 'savedAccount'> | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection: boolean,
  pinTarget: ClaudeLaunchPinTarget = {}
): Promise<string> {
  return (
    await resolveClaudeLaunchAccount(
      router,
      env,
      recordHome,
      followDesktopSelection,
      pinTarget,
      true
    )
  ).home
}

async function resolveClaudeLaunchAccount(
  router: Pick<ClaudeProfileRouter, 'systemDefaultHome' | 'savedAccount'> | undefined,
  env: Record<string, string>,
  recordHome: string,
  followDesktopSelection: boolean,
  pinTarget: ClaudeLaunchPinTarget,
  checkPinnedFolder = false
): Promise<{ home: string; pinnedSystemDefault: boolean }> {
  if (!router) {
    const home = followDesktopSelection ? defaultClaudeConfigDir(env) : recordHome
    return { home, pinnedSystemDefault: false }
  }
  const pin =
    pinTarget.probedPin !== undefined
      ? pinTarget.probedPin
      : claudePinnedAccountId(router, { worktreeId: pinTarget.worktreeId })
  const systemDefaultHome = router.systemDefaultHome()
  const home = await resolveStructuredClaudeAccountHomePath({
    launchEnv: env,
    wslDistro: null,
    ...(checkPinnedFolder && pin ? {} : { purpose: 'identity' as const }),
    ...(pinTarget.worktreeId ? { worktreeId: pinTarget.worktreeId } : {}),
    pin,
    getClaudeConfigDirectory: () => systemDefaultHome
  })
  return { home, pinnedSystemDefault: Boolean(pin) && home === systemDefaultHome.trim() }
}
