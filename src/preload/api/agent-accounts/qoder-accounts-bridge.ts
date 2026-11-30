import { ipcRenderer } from 'electron'
import { QODER_PENDING_LOGIN_URL_CHANGED_CHANNEL } from '../../../shared/agent-accounts/qoder/qoder-auth-errors'
import type { PreloadApi } from '../../api-types'

export const qoderAccountsApi = {
  list: () => ipcRenderer.invoke('qoderAccounts:list'),
  add: () => ipcRenderer.invoke('qoderAccounts:add'),
  cancelPendingLogin: (): Promise<boolean> =>
    ipcRenderer.invoke('qoderAccounts:cancelPendingLogin'),
  getPendingLoginUrl: (): Promise<string | null> =>
    ipcRenderer.invoke('qoderAccounts:pendingLoginUrl'),
  onPendingLoginUrlChanged: (callback: (url: string | null) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, url: string | null): void => callback(url)
    ipcRenderer.on(QODER_PENDING_LOGIN_URL_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(QODER_PENDING_LOGIN_URL_CHANGED_CHANNEL, listener)
  },
  reauthenticate: (args: { accountId: string }) =>
    ipcRenderer.invoke('qoderAccounts:reauthenticate', args),
  remove: (args: { accountId: string }) => ipcRenderer.invoke('qoderAccounts:remove', args),
  rename: (args: { accountId: string; displayName: string | null }) =>
    ipcRenderer.invoke('qoderAccounts:rename', args),
  select: (args: { accountId: string | null }) => ipcRenderer.invoke('qoderAccounts:select', args)
} satisfies PreloadApi['qoderAccounts']
