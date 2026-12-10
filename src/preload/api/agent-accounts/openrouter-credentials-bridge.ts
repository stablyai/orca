import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { OpenRouterCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/openrouter-credentials-status'

export const openrouterCredentialsApi = {
  getStatus: (): Promise<OpenRouterCredentialsStatus> =>
    ipcRenderer.invoke('openrouterCredentials:getStatus'),
  saveApiKey: (key: string): Promise<OpenRouterCredentialsStatus> =>
    ipcRenderer.invoke('openrouterCredentials:saveApiKey', key),
  clearApiKey: (): Promise<OpenRouterCredentialsStatus> =>
    ipcRenderer.invoke('openrouterCredentials:clearApiKey')
} satisfies PreloadApi['openrouterCredentials']
