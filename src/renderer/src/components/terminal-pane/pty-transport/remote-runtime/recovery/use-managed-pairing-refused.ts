import { getOrcadSshDeployment } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

/** Only a managed SSH server can pair this desktop again. */
export function useManagedPairingRefusal(
  environmentId: string | null
): 'access-revoked' | 'server-replaced' | null {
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
      return environment && getOrcadSshDeployment(environment) ? snapshot.blockedReason : null
    },
    null
  )
}
