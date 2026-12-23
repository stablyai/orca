import { canRecheckPairedRuntimeOnSend } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { ensureRuntimeEnvironmentCompatible } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { useAppStore } from '@/store/index'

export function checkStructuredMessageHost(environmentId: string, sendQueuedAt?: number) {
  const host = runtimeEnvironmentById(useAppStore.getState().runtimeEnvironments, environmentId)
  // A new pairing may only be known to main, which verifies the route before forcing a probe.
  const direct = !host || canRecheckPairedRuntimeOnSend(host)
  return ensureRuntimeEnvironmentCompatible(
    environmentId,
    direct ? { freshDirectStatus: true, sendQueuedAt } : {}
  )
}
