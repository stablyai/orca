import { ipcRenderer } from 'electron'
import type { ScriptDebugApi, ScriptEvent } from '../../shared/editor/script-debug'
import { subscribeToIpc } from './subscribe-to-ipc'

export const scriptDebugApi: ScriptDebugApi = {
  start: (request) => ipcRenderer.invoke('scriptDebug:start', request),
  control: (id, action) => ipcRenderer.invoke('scriptDebug:control', id, action),
  listen: (listener) =>
    subscribeToIpc('scriptDebug:event', (_event, id: string, event: ScriptEvent) =>
      listener(id, event)
    )
}
