import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'
import { getLocalPtyBackendId } from '../../../../shared/terminal/pty/lifecycle/pty-backend-id'
import { getProviderForPty } from '../provider/registry'
import type { PtyRuntimeControllerDeps } from './controller-deps'

export async function resetInputModesFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): Promise<void> {
  if (getLocalPtyBackendId(ptyId) === 'rex') {
    throw new Error('Rex input mode reset unsupported')
  }
  deps.invalidateHiddenRendererPtyTail?.(ptyId)
  // Remote reset must also ground this host window's pane.
  const window = deps.resolvePtyHolderWindow?.(ptyId)
  if (window && !window.isDestroyed() && windowHearsPty(ptyId)) {
    window.webContents.send('pty:resetInputModes:request', { ptyId })
  }
  try {
    await getProviderForPty(ptyId).resetInputModes(ptyId)
  } catch {
    /* best effort: an older daemon or relay rejects the request */
  }
}
