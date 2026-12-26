import { getLocalPtyProvider } from '../../providers/pty/registry'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { settleServeDesktopActivation } from '../serve-launch/serve-desktop-activation'
import { isServeOnOwnVirtualDisplay } from '../linux-display/ensure-virtual-display'
import { mainProcessState as state } from '../main-process-state'

export function settleDesktopActivation(): void {
  const gate = state.desktopActivationGate
  if (!gate) {
    return
  }
  settleServeDesktopActivation(gate, {
    hasPersistentPtyProvider: !(getLocalPtyProvider() instanceof LocalPtyProvider),
    onOwnVirtualDisplay: isServeOnOwnVirtualDisplay()
  })
}
