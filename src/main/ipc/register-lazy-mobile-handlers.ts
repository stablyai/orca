import { ipcMain } from 'electron'
import type { DesktopRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc-desktop'
import type { DesktopPairingNotification } from '../../shared/remote-runtime/pairing/desktop-pairing-notification'
import type { MobileRelayStatusDetail } from '../../shared/remote-runtime/relay/mobile-relay-status'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

const LAZY_MOBILE_CHANNELS = [
  'mobile:listNetworkInterfaces',
  'mobile:getPairingQR',
  'mobile:getRuntimePairingUrl',
  'mobile:listDevices',
  'mobile:listRuntimeAccessGrants',
  'mobile:revokeDevice',
  'mobile:revokeRuntimeAccess',
  'mobile:getWindowsFirewallStatus',
  'mobile:repairWindowsFirewall',
  'mobile:openWindowsNetworkSettings',
  'mobile:getRelayStatus'
] as const

export function registerLazyMobileHandlers(
  rpcServer: DesktopRuntimeRpcServer,
  dependencies: {
    getRelayStatus: () => MobileRelayStatusDetail
    consumePendingUnpairedDeviceAuthFailure: (webContentsId: number) => boolean
    consumePendingPairingNotifications: (webContentsId: number) => DesktopPairingNotification[]
  }
): void {
  ipcMain.handle('mobile:consumePendingUnpairedDeviceAuthFailure', (event) => {
    if (event.sender.isDestroyed() || event.sender.getType() !== 'window') {
      return false
    }
    return dependencies.consumePendingUnpairedDeviceAuthFailure(event.sender.id)
  })
  ipcMain.handle('mobile:consumePendingPairingNotifications', (event) => {
    if (event.sender.isDestroyed() || event.sender.getType() !== 'window') {
      return []
    }
    return dependencies.consumePendingPairingNotifications(event.sender.id)
  })
  let cacheHandlers = false
  registerLazyIpcHandleGroup(
    LAZY_MOBILE_CHANNELS,
    async (ipc) => {
      const server = await rpcServer.pairing()
      rpcServer.assertPairingAllowed()
      const { registerMobileHandlers } = await import('./mobile')
      rpcServer.assertPairingAllowed()
      registerMobileHandlers(
        server,
        { getRelayStatus: dependencies.getRelayStatus },
        {
          handle(channel, listener) {
            ipc.handle(channel, async (event, ...args) => {
              rpcServer.assertPairingAllowed()
              // QR requests order themselves before listener preparation can yield.
              if (channel !== 'mobile:getPairingQR') {
                await server.ensurePairingListener()
                rpcServer.assertPairingAllowed()
              }
              return listener(event, ...args)
            })
          }
        }
      )
      cacheHandlers = server === rpcServer.current
    },
    {
      handle(channel, listener) {
        if (channel === 'mobile:listDevices') {
          // The sidebar asks on mount. A confirmed empty list needs no pairing listener.
          ipcMain.handle(channel, async (event, ...args) => {
            const paired = await rpcServer.hasPairing()
            rpcServer.assertPairingAllowed()
            return paired ? listener(event, ...args) : { devices: [] }
          })
        } else {
          ipcMain.handle(channel, listener)
        }
      }
    },
    // An unavailable identity answers this invocation only. The next one retries validation.
    () => cacheHandlers
  )
}
