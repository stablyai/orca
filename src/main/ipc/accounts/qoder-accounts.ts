import { BrowserWindow, ipcMain } from 'electron'
import { QODER_PENDING_LOGIN_URL_CHANGED_CHANNEL } from '../../../shared/agent-accounts/qoder/qoder-auth-errors'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { QoderAccountService } from '../../qoder-accounts/service'

function broadcastQoderPendingLoginUrl(url: string | null): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(QODER_PENDING_LOGIN_URL_CHANGED_CHANNEL, url)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}

export function registerQoderAccountHandlers(
  qoderAccounts: QoderAccountService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  qoderAccounts.onPendingLoginUrlChanged(broadcastQoderPendingLoginUrl)
  ipc.handle('qoderAccounts:list', () => qoderAccounts.listAccounts())
  ipc.handle('qoderAccounts:add', () => qoderAccounts.addAccount())
  ipc.handle('qoderAccounts:cancelPendingLogin', () => qoderAccounts.cancelPendingLogin())
  ipc.handle('qoderAccounts:pendingLoginUrl', () => qoderAccounts.getPendingLoginUrl())
  ipc.handle('qoderAccounts:reauthenticate', (_event, args: { accountId: string }) =>
    qoderAccounts.reauthenticateAccount(args.accountId)
  )
  ipc.handle('qoderAccounts:remove', (_event, args: { accountId: string }) =>
    qoderAccounts.removeAccount(args.accountId)
  )
  ipc.handle(
    'qoderAccounts:rename',
    (_event, args: { accountId: string; displayName: string | null }) =>
      qoderAccounts.renameAccount(args.accountId, args.displayName)
  )
  ipc.handle('qoderAccounts:select', (_event, args: { accountId: string | null }) =>
    qoderAccounts.selectAccount(args.accountId)
  )
}
