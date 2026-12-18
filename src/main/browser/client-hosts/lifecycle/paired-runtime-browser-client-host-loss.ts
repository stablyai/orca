import {
  BROWSER_CLIENT_HOST_LOST_CHANNEL,
  type BrowserClientHostLostEvent
} from '../../../../shared/browser/client-hosting/browser-client-host-placement'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { toRemoteRuntimeClientErrorLike } from '../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import { getRuntimeDesktopSurface } from '../../../runtime/construction/runtime-desktop-surface'
import { browserHostIdleStopRefusal } from '../leases/browser-host-lease-idle-stop'

/** A host that failed has no contact edge to bring it back while the link stays up, so its windows reclaim it (#70299). */
export function publishClientHostLost(environmentId: string, error: Error): void {
  // A WSL host stopped idle stays down until a person asks for it (E9), so nothing reclaims it.
  if (
    toRemoteRuntimeClientErrorLike(error).code === RUNTIME_IDLE_STOPPED_ERROR_CODE ||
    browserHostIdleStopRefusal(environmentId) !== null
  ) {
    return
  }
  const event: BrowserClientHostLostEvent = { environmentId }
  getRuntimeDesktopSurface().sendToRenderers?.(BROWSER_CLIENT_HOST_LOST_CHANNEL, event)
}
