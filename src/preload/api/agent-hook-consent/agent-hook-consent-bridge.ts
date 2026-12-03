import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const agentHookConsentApi = {
  offer: (agent) => ipcRenderer.invoke('agent-hook-consent:offer', agent),
  decide: (args) => ipcRenderer.invoke('agent-hook-consent:decide', args),
  dismiss: (agent) => ipcRenderer.invoke('agent-hook-consent:dismiss', agent),
  statuses: (agents) => ipcRenderer.invoke('agent-hook-consent:statuses', agents)
} satisfies PreloadApi['agentHookConsent']
