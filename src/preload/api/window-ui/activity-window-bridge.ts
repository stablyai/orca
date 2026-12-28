import { ipcRenderer } from 'electron'
import type { ActivityAgentTarget } from '#shared/agent-status/presentation/activity-agent-target'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { ActivityWindowApi } from './activity-window-api'

export const activityWindowApi: ActivityWindowApi = {
  open: () => ipcRenderer.invoke('activityWindow:open'),
  openAgent: (target) => ipcRenderer.invoke('activityWindow:openAgent', target),
  onWindowClosed: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, windowKey: string): void =>
      callback(windowKey)
    return subscribeToIpc('activityWindow:windowClosed', listener)
  },
  onAgentOpened: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, target: ActivityAgentTarget): void =>
      callback(target)
    return subscribeToIpc('activityWindow:agentOpened', listener)
  },
  onActivityGone: (callback) => subscribeToIpc('activityWindow:activityGone', () => callback())
}
