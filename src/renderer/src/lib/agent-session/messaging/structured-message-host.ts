import { canRecheckPairedRuntimeOnSend } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { ensureRuntimeEnvironmentCompatible } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { readAppRuntimeEnvironment } from '@/store/slices/runtime-status/views/app-runtime-status-binding'

export function checkStructuredMessageHost(environmentId: string, sendQueuedAt?: number) {
  const host = readAppRuntimeEnvironment(environmentId)
  // A new pairing may only be known to main, which verifies the route before forcing a probe.
  if (!host) {
    return ensureRuntimeEnvironmentCompatible(environmentId, { freshDirectStatus: true })
  }
  return ensureRuntimeEnvironmentCompatible(
    environmentId,
    canRecheckPairedRuntimeOnSend(host) ? { freshDirectStatus: true, sendQueuedAt } : {}
  )
}
