import { app } from 'electron'
import {
  ensureActiveOrcaProfile,
  getOrcaProfileListState,
  setActiveOrcaProfile,
  type ActiveOrcaProfileState
} from '../../orca-profiles/profile-index-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { syncProfileDesktopEntries } from '../../window/desktop-integration/profile-desktop-entries'

export const ORCA_PROFILE_LAUNCH_SWITCH = 'orca-profile'

/**
 * Reads `--orca-profile=<id>` from the launch command line and, if it names a
 * real profile, commits it as the active one before `ensureActiveOrcaProfile`
 * reads the index — so a desktop entry (or any other launcher) can open
 * straight into a specific profile instead of whichever one was last active.
 * A missing or unknown id is a silent no-op: the ordinary persisted-active
 * profile still loads, exactly as if the switch were never passed.
 */
export function applyProfileLaunchOverride(userDataPath: string): void {
  const requestedProfileId = app.commandLine.getSwitchValue(ORCA_PROFILE_LAUNCH_SWITCH).trim()
  if (!requestedProfileId) {
    return
  }
  const { activeProfileId, profiles } = getOrcaProfileListState(userDataPath)
  if (requestedProfileId === activeProfileId) {
    return
  }
  if (!profiles.some((profile) => profile.id === requestedProfileId)) {
    console.warn(
      `[profile-launch] --${ORCA_PROFILE_LAUNCH_SWITCH}=${requestedProfileId} does not match any known profile; keeping the last active one.`
    )
    return
  }
  setActiveOrcaProfile(requestedProfileId, userDataPath)
}

/**
 * One call for startup: applies a `--orca-profile` launch override if given,
 * resolves the (now possibly overridden) active profile, and, for a desktop
 * run, keeps this machine's per-profile desktop launchers in sync with the
 * result. A headless `serve` has no launcher to offer, so its caller opts out.
 * Kept as one function so the startup file only needs a single call site.
 */
export function resolveActiveOrcaProfileForStartup(options: {
  syncDesktopEntries: boolean
}): ActiveOrcaProfileState {
  const userDataPath = getProfileUserDataPath()
  applyProfileLaunchOverride(userDataPath)
  const profile = ensureActiveOrcaProfile(userDataPath)
  if (options.syncDesktopEntries) {
    syncProfileDesktopEntries(profile.index.profiles, userDataPath)
  }
  return profile
}
