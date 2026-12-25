import {
  getOrcadSshDeployment,
  isDirectUserPairedRuntimeEnvironment
} from '../../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

/** Orca pairs a managed SSH server again by itself; 'needs-link' is a server only the user can pair again. */
export function usePairingRefusal(
  environmentId: string | null
): 'access-revoked' | 'server-replaced' | 'needs-link' | null {
  return useAppStoreFieldsWhen(
    environmentId !== null,
    ['runtimeEnvironments', 'runtimeStatusByEnvironmentId'],
    (state) => {
      if (!environmentId) {
        return null
      }
      const snapshot = state.runtimeStatusByEnvironmentId.get(environmentId)?.snapshot
      if (
        snapshot?.verification !== 'blocked' ||
        snapshot.retired ||
        (snapshot.blockedReason !== 'access-revoked' &&
          snapshot.blockedReason !== 'server-replaced')
      ) {
        return null
      }
      const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
      if (!environment) {
        return null
      }
      if (getOrcadSshDeployment(environment)) {
        return snapshot.blockedReason
      }
      return isDirectUserPairedRuntimeEnvironment(environment) ? 'needs-link' : null
    },
    null
  )
}
