import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { ZcodePlanSaveRequest } from './agent-account-api'
import type { ZcodePlanCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'

export const zcodePlanCredentialsApi = {
  getStatus: (): Promise<ZcodePlanCredentialsStatus> =>
    ipcRenderer.invoke('zcodePlanCredentials:getStatus'),
  saveApiKey: (key: string): Promise<ZcodePlanCredentialsStatus> =>
    ipcRenderer.invoke('zcodePlanCredentials:saveApiKey', key),
  clearApiKey: (): Promise<ZcodePlanCredentialsStatus> =>
    ipcRenderer.invoke('zcodePlanCredentials:clearApiKey'),
  savePlan: (plan: ZcodePlanSaveRequest): Promise<ZcodePlanCredentialsStatus> =>
    ipcRenderer.invoke('zcodePlanCredentials:savePlan', plan),
  removePlan: (id: string): Promise<ZcodePlanCredentialsStatus> =>
    ipcRenderer.invoke('zcodePlanCredentials:removePlan', id),
  selectPlan: (id: string): Promise<ZcodePlanCredentialsStatus> =>
    ipcRenderer.invoke('zcodePlanCredentials:selectPlan', id)
} satisfies PreloadApi['zcodePlanCredentials']
