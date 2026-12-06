import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { QwenTokenPlanCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/qwen-token-plan-sites'

export const qwenTokenPlanCredentialsApi = {
  getStatus: (): Promise<QwenTokenPlanCredentialsStatus> =>
    ipcRenderer.invoke('qwenTokenPlanCredentials:getStatus'),
  saveCookie: (cookie: string): Promise<QwenTokenPlanCredentialsStatus> =>
    ipcRenderer.invoke('qwenTokenPlanCredentials:saveCookie', cookie),
  clearCookie: (): Promise<QwenTokenPlanCredentialsStatus> =>
    ipcRenderer.invoke('qwenTokenPlanCredentials:clearCookie')
} satisfies PreloadApi['qwenTokenPlanCredentials']
