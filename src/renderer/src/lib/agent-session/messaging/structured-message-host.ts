import { canRecheckPairedRuntimeOnSend } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { ensureRuntimeEnvironmentCompatible } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { readAppRuntimeEnvironment } from '@/store/slices/runtime-status/views/app-runtime-status-binding'

export function checkStructuredMessageHost(environmentId: string, sendQueuedAt?: number) {
  const host = readAppRuntimeEnvironment(environmentId)
  // A new pairing may only be known to main, which verifies the route before forcing a probe.
  return ensureRuntimeEnvironmentCompatible(
    environmentId,
    (host ? canRecheckPairedRuntimeOnSend(host) : !parseRelayedWslHostEnvironmentId(environmentId))
      ? { directSendQueuedAt: sendQueuedAt ?? Date.now() }
      : {}
  )
}
