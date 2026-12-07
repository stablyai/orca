import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { AgentSecretApprovalRequest } from '../../../shared/agent-secrets/agent-secret-approval-types'
import {
  listPendingSecretApprovals,
  resolvePendingSecretApproval
} from '../../agent-secrets/agent-secret-approval'
import { isTrustedBrowserRenderer } from '../browser/browser-renderer-trust'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export function registerSecretApprovalIpcHandlers(ipc: IpcHandleRegistrar): void {
  const listChannel = 'cliVault:listPendingApprovals'
  const respondChannel = 'cliVault:respondApproval'
  if (ipc === ipcMain) {
    ipcMain.removeHandler(listChannel)
    ipcMain.removeHandler(respondChannel)
  }
  ipc.handle(listChannel, (event: IpcMainInvokeEvent): AgentSecretApprovalRequest[] => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return []
    }
    return listPendingSecretApprovals()
  })
  ipc.handle(respondChannel, (event: IpcMainInvokeEvent, raw: unknown): boolean => {
    if (!isTrustedBrowserRenderer(event.sender) || typeof raw !== 'object' || raw === null) {
      return false
    }
    const rec = raw as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id : ''
    return resolvePendingSecretApproval(id, rec.allowed === true)
  })
}
