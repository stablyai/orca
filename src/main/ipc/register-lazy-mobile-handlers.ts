import { app, ipcMain, shell } from 'electron'
import {
  BACKEND_MOBILE_IPC_INVOKE_CHANNELS,
  DESKTOP_MOBILE_IPC_CHANNELS
} from '#shared/backend/backend-mobile-ipc-channels'
import type { DesktopPairingNotification } from '#shared/remote-runtime/pairing/desktop-pairing-notification'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { getDesktopRelayStatus } from '../startup/cloud-startup/main-process-relay-status'
import { mainProcessState as state } from '../startup/main-process-state'
import { mainWindowWebContents } from '../window/app-window-registry'
import { sendToAllFullWindows, sendToMainWindow } from '../window/app-window-routing'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

export function publishPairingNotification(notification: DesktopPairingNotification): void {
  const queue = state.core.pendingDesktopPairingNotifications
  const existingIndex = queue.findIndex((item) => item.deviceId === notification.deviceId)
  if (existingIndex !== -1) {
    queue.splice(existingIndex, 1)
  }
  queue.push(notification)
  if (queue.length > 8) {
    queue.splice(0, queue.length - 8)
  }
  sendToMainWindow('mobile:pairingNotification')
}

export function publishUnpairedDeviceAuthFailure(): void {
  state.core.pendingUnpairedDeviceAuthFailure = true
  sendToMainWindow('mobile:unpairedDeviceAuthFailure')
}

export function registerLazyMobileHandlers(rpcServer?: OrcaRuntimeRpcServer, serve = false): void {
  const [openSettings, relayStatus] = DESKTOP_MOBILE_IPC_CHANNELS
  ipcMain.handle(openSettings, async ({ sender }) => {
    if (sender.isDestroyed() || sender.getType() !== 'window' || process.platform !== 'win32') {
      return false
    }
    await shell.openExternal('ms-settings:network-status')
    return true
  })
  ipcMain.handle(relayStatus, getDesktopRelayStatus)
  ipcMain.handle('mobile:consumePendingUnpairedDeviceAuthFailure', ({ sender }) => {
    if (
      sender.isDestroyed() ||
      sender.getType() !== 'window' ||
      mainWindowWebContents()?.id !== sender.id ||
      !state.core.pendingUnpairedDeviceAuthFailure
    ) {
      return false
    }
    state.core.pendingUnpairedDeviceAuthFailure = false
    return true
  })
  ipcMain.handle('mobile:consumePendingPairingNotifications', ({ sender }) => {
    if (
      sender.isDestroyed() ||
      sender.getType() !== 'window' ||
      mainWindowWebContents()?.id !== sender.id
    ) {
      return []
    }
    return state.core.pendingDesktopPairingNotifications.splice(0)
  })
  if (!rpcServer) {
    return
  }
  rpcServer.setOnPairedDevicesChanged(() => {
    sendToAllFullWindows('mobile:devicesChanged')
  })
  if (!serve) {
    rpcServer.setOnDesktopPairingNotification(publishPairingNotification)
  }
  rpcServer.setOnUnpairedDeviceAuthFailure(publishUnpairedDeviceAuthFailure)
  registerLazyIpcHandleGroup(BACKEND_MOBILE_IPC_INVOKE_CHANNELS, async (ipc) => {
    const { registerMobileHandlers } = await import('./mobile')
    registerMobileHandlers(
      rpcServer,
      {
        platform: process.platform,
        isPackaged: app.isPackaged,
        executablePath: process.execPath,
        systemRoot: process.env.SystemRoot
      },
      (sender) => !sender.isDestroyed() && sender.getType() === 'window',
      ipc
    )
  })
}
