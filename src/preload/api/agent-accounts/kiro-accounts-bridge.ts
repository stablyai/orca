import { ipcRenderer } from 'electron'
import type { KiroAccountStatus } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { PreloadApi } from '../../api-types'

export const kiroAccountsApi = {
  getStatus: (): Promise<KiroAccountStatus> => ipcRenderer.invoke('kiroAccounts:getStatus')
} satisfies PreloadApi['kiroAccounts']
