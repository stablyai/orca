import { ipcRenderer } from 'electron'
import type { OpenCodeGoCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/opencode-go-credentials-status'
import type { PreloadApi } from '../../api-types'

export const opencodeGoCredentialsApi = {
  getStatus: (): Promise<OpenCodeGoCredentialsStatus> =>
    ipcRenderer.invoke('opencodeGoCredentials:getStatus'),
  saveApiKey: (key: string): Promise<OpenCodeGoCredentialsStatus> =>
    ipcRenderer.invoke('opencodeGoCredentials:saveApiKey', key),
  clearApiKey: (): Promise<OpenCodeGoCredentialsStatus> =>
    ipcRenderer.invoke('opencodeGoCredentials:clearApiKey')
} satisfies PreloadApi['opencodeGoCredentials']
