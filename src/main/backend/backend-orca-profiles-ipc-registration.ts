import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-group'
import { registerOrcaProfileHandlers } from '../ipc/profiles/orca-profiles'
import {
  broadcastOrcaProfileAuthStatusChanged,
  broadcastOrcaProfileSignInProgressChanged
} from '../ipc/profiles/orca-profile-auth-status-broadcast'
import { getOrcaCloudSignInProgress } from '../orca-profiles/cloud-auth/profile-cloud-sign-in-progress'
import type { OrcaAccountService } from '../orca-profiles/orca-account-service'
import { resolveBackendSenderWindow } from './backend-core-ipc-host'

export function registerBackendOrcaProfilesIpcHandlers(options: {
  registrar: IpcHandleRegistrar
  services: { orcaAccount: OrcaAccountService }
}): () => void {
  const dispose = registerOrcaProfileHandlers(
    options.registrar,
    options.services.orcaAccount,
    (event) => resolveBackendSenderWindow(event.sender) !== null
  )
  // Replacement backends must clear the previous browser wait in surviving windows.
  broadcastOrcaProfileAuthStatusChanged()
  broadcastOrcaProfileSignInProgressChanged(getOrcaCloudSignInProgress())
  return dispose
}
