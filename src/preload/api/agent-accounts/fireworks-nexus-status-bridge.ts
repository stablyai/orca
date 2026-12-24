import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import type { FireworksNexusStatus } from '../../../shared/agent-accounts/usage-credentials/fireworks-nexus-status'

export const fireworksNexusStatusApi = {
  getStatus: (): Promise<FireworksNexusStatus> => ipcRenderer.invoke('fireworksNexus:getStatus')
} satisfies PreloadApi['fireworksNexusStatus']
