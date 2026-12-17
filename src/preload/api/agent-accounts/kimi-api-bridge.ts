import { ipcRenderer } from 'electron'
import type { KimiDesktopApi } from '../../../shared/agent-usage/kimi-api'

export const kimiApi: KimiDesktopApi = {
  read: () => ipcRenderer.invoke('kimiApi:read'),
  refresh: (manual) => ipcRenderer.invoke('kimiApi:refresh', manual),
  replace: (key) => ipcRenderer.invoke('kimiApi:replace', key),
  automatic: (enabled, revision) => ipcRenderer.invoke('kimiApi:automatic', enabled, revision),
  onChange(listener) {
    const changed = () => listener()
    ipcRenderer.on('kimiApi:changed', changed)
    return () => {
      ipcRenderer.removeListener('kimiApi:changed', changed)
    }
  }
}
