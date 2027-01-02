import * as desktopPairing from './backend-desktop-pairing'
import {
  setBackgroundWindowOpener,
  setMobilePairingUiOpener
} from '../window/activation/background-window-open'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'
import type { BackendCoreHost } from './core-runtime'

export function installBackendMobileHost({
  callHost,
  notifyHost,
  hostSend,
  registerCleanup
}: Pick<
  RegisterBackendIpcRowsOptions,
  'callHost' | 'notifyHost' | 'hostSend' | 'registerCleanup'
>): Pick<BackendCoreHost, 'desktopPairing' | 'installMobileListeners' | 'publishRelayStatus'> {
  const openWindow = async (target: 'background' | 'pairing', environmentId?: string) =>
    (await callHost({ op: 'mobile', action: { kind: 'open', target, environmentId } })) === true
  setBackgroundWindowOpener(() => openWindow('background'))
  setMobilePairingUiOpener((environmentId) => openWindow('pairing', environmentId))
  registerCleanup(() => {
    setBackgroundWindowOpener(null)
    setMobilePairingUiOpener(null)
  })
  return {
    desktopPairing,
    installMobileListeners(rpc) {
      rpc.setOnPairedDevicesChanged(() => void hostSend(null, 'mobile:devicesChanged', []))
      rpc.setOnDesktopPairingNotification(
        (notification) =>
          void notifyHost({ op: 'mobile', action: { kind: 'pairing', notification } })
      )
      rpc.setOnUnpairedDeviceAuthFailure(() =>
        callHost({ op: 'mobile', action: { kind: 'refused' } })
      )
    },
    publishRelayStatus(status, cellUrl, clockOffsetMs, reason) {
      void notifyHost({
        op: 'mobile',
        action: { kind: 'status', status, cellUrl, clockOffsetMs, reason }
      })
    }
  }
}
