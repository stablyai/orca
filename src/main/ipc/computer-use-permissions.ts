import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type {
  ComputerUsePermissionId,
  ComputerUsePermissionResetResult,
  ComputerUsePermissionSetupResult,
  ComputerUsePermissionStatusResult
} from '#shared/computer/computer-use-permissions-types'
import { computerUsePermissionStatusGate } from '../computer/macos-permissions/macos-computer-use-permission-status-gate'
import { isFullTrustWindowSender } from '../window/app-window-registry'
import { RuntimeClientError } from '../computer/runtime-client-error'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'

export function registerComputerUsePermissionHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'computerUsePermissions:openSetup',
    async (
      event,
      args?: { id?: ComputerUsePermissionId }
    ): Promise<ComputerUsePermissionSetupResult> => {
      if (event.senderFrame !== event.sender.mainFrame || !isFullTrustWindowSender(event.sender)) {
        throw new RuntimeClientError(
          'approval_required',
          'Permission setup is available only to the local desktop operator.'
        )
      }
      const { openDesktopComputerUseSetup } = await import('./desktop-computer-use-setup')
      const lifetime = abortWhenRendererGone(event.sender)
      try {
        return await openDesktopComputerUseSetup(args?.id, lifetime.signal)
      } finally {
        lifetime.dispose()
      }
    }
  )
  ipc.handle('computerUsePermissions:getStatus', (): Promise<ComputerUsePermissionStatusResult> =>
    computerUsePermissionStatusGate.read()
  )
  ipc.handle(
    'computerUsePermissions:reset',
    async (): Promise<ComputerUsePermissionResetResult> => {
      const { resetComputerUsePermissions } =
        await import('../computer/macos-permissions/macos-computer-use-permissions')
      return resetComputerUsePermissions()
    }
  )
}
