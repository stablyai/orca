import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { DeepSeekCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/deepseek-credentials-status'

export const deepseekCredentialsApi = {
  getStatus: (): Promise<DeepSeekCredentialsStatus> =>
    ipcRenderer.invoke('deepseekCredentials:getStatus'),
  saveApiKey: (key: string): Promise<DeepSeekCredentialsStatus> =>
    ipcRenderer.invoke('deepseekCredentials:saveApiKey', key),
  clearApiKey: (): Promise<DeepSeekCredentialsStatus> =>
    ipcRenderer.invoke('deepseekCredentials:clearApiKey')
} satisfies PreloadApi['deepseekCredentials']
