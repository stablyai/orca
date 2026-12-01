import type { ActiveOrcaProfileState } from '../../orca-profiles/profile-index-store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { initSshHostKeyStoreFile } from '../../ssh/host-keys/ssh-host-key-store'
import { initOrcadHeldFenceTokenFile } from '../../managed-server/activation/orcad-held-fence-tokens'
import { setDefaultWslDistroOverride } from '../../git/command-runner/host-routing/wsl-command-resolution'
import { initializeActiveTeamProfile } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { readStoredTeamPolicySession } from '../../orca-profiles/cloud-session/profile-cloud-session-store'

/** Read first without changing A's globals; publish together with the store/index cutover. */
export async function prepareProfileNativeState(
  profile: ActiveOrcaProfileState,
  settings: GlobalSettings,
  userDataPath: string
): Promise<() => void> {
  const session = profile.profile.cloud
    ? await readStoredTeamPolicySession(profile.profile.id, userDataPath)
    : undefined
  return () => {
    initSshHostKeyStoreFile(profile.dataFile)
    initOrcadHeldFenceTokenFile(profile.dataFile)
    setDefaultWslDistroOverride(settings.terminalWindowsWslDistro ?? null)
    initializeActiveTeamProfile(userDataPath, profile.profile)(session)
  }
}
