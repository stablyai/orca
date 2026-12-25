import { ipcRenderer } from 'electron'
import type { Bf16CredentialsStatus } from '#shared/agent-accounts/usage-credentials/bf16-credentials-status'
import type { PreloadApi } from '../../api-types'

export const bf16CredentialsApi = {
  getStatus: (): Promise<Bf16CredentialsStatus> => ipcRenderer.invoke('bf16Credentials:getStatus'),
  saveApiKey: (key: string): Promise<Bf16CredentialsStatus> =>
    ipcRenderer.invoke('bf16Credentials:saveApiKey', key),
  clearApiKey: (): Promise<Bf16CredentialsStatus> =>
    ipcRenderer.invoke('bf16Credentials:clearApiKey')
} satisfies PreloadApi['bf16Credentials']
