import type { ActiveOrcaProfileState } from '../../orca-profiles/profile-index-store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { initializeBrowserClientHostId } from '../../browser/client-hosts/lifecycle/browser-client-host-id'
import { initSshHostKeyStoreFile } from '../../ssh/host-keys/ssh-host-key-store'
import { initOrcadHeldFenceTokenFile } from '../../managed-server/activation/orcad-held-fence-tokens'
import { applyElectronProxySettings } from '../../network/proxy-settings'
import { setDefaultWslDistroOverride } from '../../git/command-runner/host-routing/wsl-command-resolution'
import { initializeTeamCapabilities } from '../../orca-profiles/cloud-auth/initialize-team-capabilities'

/** Windows and cloud admission remain held until this either commits or restores the outgoing state. */
export async function applyProfileNativeState(
  profile: ActiveOrcaProfileState,
  settings: GlobalSettings,
  userDataPath: string
): Promise<void> {
  initializeBrowserClientHostId(profile.profileDirectory)
  initSshHostKeyStoreFile(profile.dataFile)
  initOrcadHeldFenceTokenFile(profile.dataFile)
  setDefaultWslDistroOverride(settings.terminalWindowsWslDistro ?? null)
  await applyElectronProxySettings(settings)
  await initializeTeamCapabilities(userDataPath, profile.profile)
}
