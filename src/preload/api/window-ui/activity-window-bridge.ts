import { ipcRenderer } from 'electron'
import type { ActivityAgentTarget } from '#shared/window-ownership/activity-agent-target'
import type {
  ActivityMirrorFrame,
  ActivityMirrorRequest
} from '#shared/window-ownership/activity-window-mirror'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { ActivityWindowApi, ActivityWindowViewApi } from './activity-window-api'

export const activityWindowApi: ActivityWindowApi = {
  open: () => ipcRenderer.invoke('activityWindow:open'),
  onAgentOpened: (callback) =>
    subscribeToIpc('activityWindow:agentOpened', (_event, target: ActivityAgentTarget) =>
      callback(target)
    ),
  consumePendingAgentOpen: () => ipcRenderer.invoke('activityWindow:consumePendingAgentOpen'),
  mirrorRequest: () => ipcRenderer.invoke('activityWindow:mirrorRequest'),
  publishMirror: (update) => ipcRenderer.invoke('activityWindow:publishMirror', update),
  onMirrorRequest: (callback) =>
    subscribeToIpc('activityWindow:mirrorRequest', (_event, request: ActivityMirrorRequest) =>
      callback(request)
    ),
  onMirrorStop: (callback) => subscribeToIpc('activityWindow:mirrorStop', () => callback())
}

export const activityWindowViewApi: ActivityWindowViewApi = {
  openAgent: (target) => ipcRenderer.invoke('activityWindow:openAgent', target),
  receiveMirror: () => ipcRenderer.invoke('activityWindow:receiveMirror'),
  onMirrorFrame: (callback) =>
    subscribeToIpc('activityWindow:mirrorFrame', (_event, frame: ActivityMirrorFrame) =>
      callback(frame)
    ),
  onWindowGone: (callback) =>
    subscribeToIpc('activityWindow:windowGone', (_event, windowKey: string) => callback(windowKey))
}
