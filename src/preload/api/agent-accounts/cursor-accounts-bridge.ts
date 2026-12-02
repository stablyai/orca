import { ipcRenderer } from 'electron'
import type { CursorAccountStatus } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { CursorAccountPoolState } from '../../../shared/cursor-accounts/cursor-account-pool-state'
import type { PreloadApi } from '../../api-types'

export const cursorAccountsApi = {
  getStatus: (): Promise<CursorAccountStatus> => ipcRenderer.invoke('cursorAccounts:getStatus'),
  list: () => ipcRenderer.invoke('cursorAccounts:list'),
  reorder: (ids: string[]) => ipcRenderer.invoke('cursorAccounts:reorder', ids),
  logout: (id: string) => ipcRenderer.invoke('cursorAccounts:logout', id),
  remove: (id: string) => ipcRenderer.invoke('cursorAccounts:remove', id),
  add: () => ipcRenderer.invoke('cursorAccounts:add'),
  cancelAdd: () => ipcRenderer.invoke('cursorAccounts:cancelAdd'),
  refresh: (id?: string) => ipcRenderer.invoke('cursorAccounts:refresh', id),
  onChanged: (callback) => {
    const listener = (_event: unknown, state: CursorAccountPoolState): void => callback(state)
    ipcRenderer.on('cursorAccounts:changed', listener)
    return () => ipcRenderer.removeListener('cursorAccounts:changed', listener)
  }
} satisfies PreloadApi['cursorAccounts']
