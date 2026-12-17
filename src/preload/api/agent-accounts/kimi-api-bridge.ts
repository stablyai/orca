import { ipcRenderer } from 'electron'
import type { KimiDesktopApi } from '../../../shared/agent-usage/kimi-api'

export const kimiApi: KimiDesktopApi = {
  read: (mode) => ipcRenderer.invoke('kimiApi:read', mode),
  refresh: (...args) => ipcRenderer.invoke('kimiApi:refresh', ...args),
  replace: (...args) => ipcRenderer.invoke('kimiApi:replace', ...args),
  visibility: (visible, revision) => ipcRenderer.invoke('kimiApi:visibility', visible, revision),
  automatic: (enabled, revision) => ipcRenderer.invoke('kimiApi:automatic', enabled, revision),
  onChange(listener) {
    const changed = () => listener()
    ipcRenderer.on('kimiApi:changed', changed)
    return () => {
      ipcRenderer.removeListener('kimiApi:changed', changed)
    }
  }
}
