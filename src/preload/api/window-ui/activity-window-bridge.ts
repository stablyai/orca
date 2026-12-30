import { ipcRenderer } from 'electron'
import type { ActivityAgentTarget } from '#shared/window-ownership/activity-agent-target'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { ActivityWindowApi } from './activity-window-api'

export const activityWindowApi: ActivityWindowApi = {
  open: () => ipcRenderer.invoke('activityWindow:open'),
  openAgent: (target) => ipcRenderer.invoke('activityWindow:openAgent', target),
  onAgentOpened: (callback) =>
    subscribeToIpc('activityWindow:agentOpened', (_event, target: ActivityAgentTarget) =>
      callback(target)
    ),
  consumePendingAgentOpen: () => ipcRenderer.invoke('activityWindow:consumePendingAgentOpen'),
  onAgentOpenSuperseded: (callback) =>
    subscribeToIpc('activityWindow:agentOpenSuperseded', () => callback())
}
