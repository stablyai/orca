import { inventoriesCurrentDaemon } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import { getDaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-state'
import { settleServeDesktopActivation } from '../serve-launch/serve-desktop-activation'
import { isServeOnOwnVirtualDisplay } from '../linux-display/ensure-virtual-display'
import { mainProcessState as state } from '../main-process-state'

export function settleDesktopActivation(): void {
  const gate = state.desktopActivationGate
  if (!gate) {
    return
  }
  const provider = getDaemonProvider()
  settleServeDesktopActivation(gate, {
    hasPersistentPtyProvider: provider !== null && inventoriesCurrentDaemon(provider),
    onOwnVirtualDisplay: isServeOnOwnVirtualDisplay()
  })
}
