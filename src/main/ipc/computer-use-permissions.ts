import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type {
  ComputerUsePermissionId,
  ComputerUsePermissionResetResult,
  ComputerUsePermissionSetupResult,
  ComputerUsePermissionStatusResult
} from '../../shared/computer/computer-use-permissions-types'
import { computerUsePermissionStatusGate } from '../computer/macos-permissions/macos-computer-use-permission-status-gate'
import type { ComputerBatchApprovedApp } from '../../shared/computer/computer-batch-types'
import { mainI18n } from '../i18n/main-i18n'

export function registerComputerUsePermissionHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle(
    'computerUsePermissions:openSetup',
    async (
      _event,
      args?: { id?: ComputerUsePermissionId }
    ): Promise<ComputerUsePermissionSetupResult> => {
      const { openComputerUsePermissions } =
        await import('../computer/macos-permissions/macos-computer-use-permissions')
      return openComputerUsePermissions(args?.id, {
        locale: mainI18n.resolvedLanguage ?? mainI18n.language
      })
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
  // Why list and remove only: an approval is created by the user's answer in the overlay, never over IPC.
  ipc.handle(
    'computerUsePermissions:listBatchApprovedApps',
    async (): Promise<ComputerBatchApprovedApp[]> => {
      const { getComputerBatchApprovals } =
        await import('../computer/overlay/computer-batch-overlay')
      return await getComputerBatchApprovals().list()
    }
  )
  ipc.handle(
    'computerUsePermissions:removeBatchApprovedApp',
    async (_event, args?: { bundleId?: unknown }): Promise<ComputerBatchApprovedApp[]> => {
      const { getComputerBatchApprovals } =
        await import('../computer/overlay/computer-batch-overlay')
      const approvals = getComputerBatchApprovals()
      if (typeof args?.bundleId === 'string') {
        await approvals.revoke(args.bundleId)
      }
      return await approvals.list()
    }
  )
}
