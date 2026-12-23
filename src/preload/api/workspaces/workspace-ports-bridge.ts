import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { WorkspacePortAdvertisedUrlChangedEvent } from '../../../shared/workspace/ports/workspace-ports'
import type { PreloadApi } from '../../api-types'

export const workspacePortsApi = {
  scan: (args) => ipcRenderer.invoke('workspacePorts:scan', args),
  kill: (args) => ipcRenderer.invoke('workspacePorts:kill', args),
  probePage: (args) => ipcRenderer.invoke('workspacePorts:probePage', args),
  onAdvertisedUrlChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: WorkspacePortAdvertisedUrlChangedEvent
    ): void => callback(event)
    return subscribeToIpc('workspacePorts:advertised-url-changed', listener)
  }
} satisfies PreloadApi['workspacePorts']
