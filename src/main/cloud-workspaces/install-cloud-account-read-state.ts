// Desktop only: the reader key lives in the OS keychain (Electron safeStorage), so sign-out's
// read-state cleanup is wired here rather than imported by the sign-in code orcad also runs.
import { installCloudAccountReadStateHooks } from '../orca-profiles/cloud-auth/profile-cloud-sign-in-session-data'
import { clearCloudReadState, revokeCloudReaderKeyBestEffort } from './cloud-read-state'

export function installCloudAccountReadState(): void {
  installCloudAccountReadStateHooks({
    clear: clearCloudReadState,
    revokeBestEffort: () => revokeCloudReaderKeyBestEffort()
  })
}
