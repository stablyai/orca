/**
 * A WSL host's own Claude launches refresh the selected account folder from the distro user's
 * ~/.claude first, as the desktop's launches into the distro do. Without it the folder stays as it
 * was when the account was added: Claude replays its first-run screens and misses settings changes.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix } from 'node:path'
import type { HostAccountLaunchEnv } from '../../../shared/agent-launch/startup/host-account-launch-env'
import { claudeProfileMarkerPath } from '../../claude-accounts/profiles/claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../../claude-accounts/profiles/setup/claude-profile-setup'
import type { ClaudeProfileConfigSync } from '../../claude-accounts/profiles/setup/claude-profile-provisioning'
import { wslClaudeProfile } from '../../claude-accounts/profiles/wsl/claude-profile-wsl-paths'
import { provisionWslClaudeAccountProfile } from '../../claude-accounts/profiles/wsl/claude-profile-wsl-provision'

/** The desktop router's cap: a slow refresh delays a launch this long, then runs alongside it. */
const REFRESH_WAIT_MS = 5_000

type Provision = (
  userHome: string,
  distro: string,
  accountId: string,
  configSync: ClaudeProfileConfigSync
) => Promise<ClaudeProfileSetupReport>

export function createWslHostClaudeProfileRefresh(
  args: {
    userHome?: string
    provision?: Provision
    hasMarker?: (markerPath: string) => boolean
    waitMs?: number
  } = {}
): (launchEnv: HostAccountLaunchEnv) => Promise<void> {
  const userHome = args.userHome ?? homedir()
  const provision = args.provision ?? provisionWslClaudeAccountProfile
  const hasMarker = args.hasMarker ?? existsSync
  const profiles = new Map<
    string,
    { configSync: ClaudeProfileConfigSync; running?: Promise<void> }
  >()

  return async (launchEnv) => {
    const configDir = launchEnv.claude.CLAUDE_CONFIG_DIR
    if (!configDir) {
      return
    }
    const accountId = posix.basename(posix.dirname(configDir))
    let profile: ReturnType<typeof wslClaudeProfile>['profile']
    try {
      profile = wslClaudeProfile(userHome, launchEnv.wslDistro, accountId).profile
    } catch {
      // Not an Orca account folder (its id does not parse): nothing of ours to refresh.
      return
    }
    // Why both: only Orca's own folder for this account is rewritten, and only one the desktop
    // already set up; a missing folder is the desktop's to create when the account is added.
    if (profile.home !== configDir || !hasMarker(claudeProfileMarkerPath(profile))) {
      profiles.delete(configDir)
      return
    }
    let state = profiles.get(configDir)
    if (!state) {
      state = { configSync: {} }
      profiles.set(configDir, state)
    }
    const entry = state
    let refresh = entry.running
    if (!refresh) {
      refresh = provision(userHome, launchEnv.wslDistro, accountId, entry.configSync)
        .then((report) => {
          if (report.outcome !== 'prepared' || report.warnings.length > 0) {
            console.warn('[claude-profile] WSL host account refresh was incomplete:', report)
          }
        })
        .catch((error: unknown) => {
          console.warn('[claude-profile] WSL host account refresh failed:', error)
        })
        .finally(() => {
          entry.running = undefined
        })
      entry.running = refresh
    }
    // Why capped and never thrown: a set-up folder runs on its last refresh rather than not at all.
    const waitMs = args.waitMs ?? REFRESH_WAIT_MS
    await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, waitMs).unref())])
  }
}
