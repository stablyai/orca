import { ipcRenderer } from 'electron'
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
  inspectRemoval: (args: { accountId: string }) =>
    ipcRenderer.invoke('claudeAccounts:inspectRemoval', args),
  cancelInspectRemoval: (): Promise<void> =>
    ipcRenderer.invoke('claudeAccounts:cancelInspectRemoval'),
  remove: (args: { accountId: string; deleteHistory?: boolean }) =>
    ipcRenderer.invoke('claudeAccounts:remove', args),
  rename: (args: { accountId: string; displayName: string | null }) =>
    ipcRenderer.invoke('claudeAccounts:rename', args),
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
    ipcRenderer.on('claudeAccounts:selectedElsewhere', listener)
    return () => ipcRenderer.removeListener('claudeAccounts:selectedElsewhere', listener)
  }
} satisfies PreloadApi['claudeAccounts']
