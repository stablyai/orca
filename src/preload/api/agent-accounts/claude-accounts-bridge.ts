import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  ClaudeAccountSelectionChange,
  ClaudeHostRunningSessionsMove
} from '../../../shared/agent-accounts/managed-account-types'
import type { ClaudeHostSelectionChange } from '../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { PreloadApi } from '../../api-types'

export const claudeAccountsApi = {
  list: () => ipcRenderer.invoke('claudeAccounts:list'),
  add: (args?: { runtime?: 'host' | 'wsl'; wslDistro?: string | null; copyLink?: boolean }) =>
    ipcRenderer.invoke('claudeAccounts:add', args),
  cancelPendingLogin: (): Promise<boolean> =>
    ipcRenderer.invoke('claudeAccounts:cancelPendingLogin'),
  reauthenticate: (args: { accountId: string; copyLink?: boolean }) =>
    ipcRenderer.invoke('claudeAccounts:reauthenticate', args),
  waitForSignInLink: (): Promise<string | null> =>
    ipcRenderer.invoke('claudeAccounts:waitForSignInLink'),
  remove: (args: { accountId: string }) => ipcRenderer.invoke('claudeAccounts:remove', args),
  rename: (args: { accountId: string; displayName: string | null }) =>
    ipcRenderer.invoke('claudeAccounts:rename', args),
  setConfigDir: (args: { accountId: string | null; dir: string | null }) =>
    ipcRenderer.invoke('claudeAccounts:setConfigDir', args),
  pickConfigDir: (args: { accountId: string | null }) =>
    ipcRenderer.invoke('claudeAccounts:pickConfigDir', args),
  select: (args: {
    accountId: string | null
    runtime?: 'host' | 'wsl'
    wslDistro?: string | null
  }) => ipcRenderer.invoke('claudeAccounts:select', args),
  moveUnheldRunningSessions: (args: {
    change: ClaudeHostSelectionChange
    heldPtyIds: string[]
  }): Promise<ClaudeHostRunningSessionsMove | undefined> =>
    ipcRenderer.invoke('claudeAccounts:moveUnheldRunningSessions', args),
  onSelectedElsewhere: (callback: (change: ClaudeAccountSelectionChange) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: ClaudeAccountSelectionChange) =>
      callback(change)
    return subscribeToIpc('claudeAccounts:selectedElsewhere', listener)
  }
} satisfies PreloadApi['claudeAccounts']
