import { desktopSelection } from '../../providers/accounts/host-account-mutation-queue'
import { ipcMain } from 'electron'
import type { ClaudeAccountService } from '../../claude-accounts/service'
import type { ClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export function registerClaudeAccountIpcHandlers(
  claudeAccounts: ClaudeAccountService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('claudeAccounts:list', () => claudeAccounts.listAccountsAsync())
  ipc.handle(
    'claudeAccounts:add',
    (_event, args?: ClaudeAccountSelectionTarget & { copyLink?: boolean }) =>
      claudeAccounts.addAccount(args, args?.copyLink)
  )
  ipc.handle('claudeAccounts:cancelPendingLogin', () => claudeAccounts.cancelPendingLogin())
  ipc.handle(
    'claudeAccounts:reauthenticate',
    (_event, args: { accountId: string; copyLink?: boolean }) =>
      claudeAccounts.reauthenticateAccount(args.accountId, args.copyLink)
  )
  ipc.handle('claudeAccounts:waitForSignInLink', () => claudeAccounts.waitForSignInLink())
  ipc.handle('claudeAccounts:remove', (_event, args: { accountId: string }) =>
    claudeAccounts.removeAccount(args.accountId)
  )
  ipc.handle(
    'claudeAccounts:rename',
    (_event, args: { accountId: string; displayName: string | null }) =>
      claudeAccounts.withSystemDefaultSignInStatus(
        claudeAccounts.renameAccount(args.accountId, args.displayName)
      )
  )
  ipc.handle(
    'claudeAccounts:select',
    (_event, args: { accountId: string | null } & ClaudeAccountSelectionTarget) =>
      desktopSelection(
        args.runtime
          ? claudeAccounts.selectAccountForTarget(args.accountId, args)
          : claudeAccounts.selectAccount(args.accountId),
        args.accountId,
        args.runtime === 'wsl' ? undefined : 'desktop'
      )
  )
}
