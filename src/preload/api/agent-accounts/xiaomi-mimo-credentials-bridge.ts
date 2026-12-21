import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { XiaomiMimoCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/xiaomi-mimo-credentials-status'

export const xiaomiMimoCredentialsApi = {
  getStatus: (): Promise<XiaomiMimoCredentialsStatus> =>
    ipcRenderer.invoke('xiaomiMimoCredentials:getStatus'),
  saveCookie: (cookie: string): Promise<XiaomiMimoCredentialsStatus> =>
    ipcRenderer.invoke('xiaomiMimoCredentials:saveCookie', cookie),
  clearCookie: (): Promise<XiaomiMimoCredentialsStatus> =>
    ipcRenderer.invoke('xiaomiMimoCredentials:clearCookie')
} satisfies PreloadApi['xiaomiMimoCredentials']
