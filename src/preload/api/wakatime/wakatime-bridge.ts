import { ipcRenderer } from 'electron'
import type { WakaTimeStatusSnapshot } from '../../../shared/wakatime/wakatime-types'
import type { WakaTimeApi } from './wakatime-api'

export const wakatimeApi: WakaTimeApi = {
  getStatus: () => ipcRenderer.invoke('wakatime:get-status'),
  recordActivity: (event) => {
    ipcRenderer.send('wakatime:record-activity', event)
  },
  syncOpenProjects: (projects) => {
    ipcRenderer.send('wakatime:sync-open-projects', projects)
  },
  setRemoteOwnedHosts: (environmentIds) => {
    ipcRenderer.send('wakatime:set-remote-owned-hosts', environmentIds)
  },
  flush: () => ipcRenderer.invoke('wakatime:flush'),
  togglePause: () => ipcRenderer.invoke('wakatime:toggle-pause'),
  setApiKey: (apiKey) => ipcRenderer.invoke('wakatime:set-api-key', apiKey),
  clearApiKey: () => ipcRenderer.invoke('wakatime:clear-api-key'),
  setOAuthToken: (token) => ipcRenderer.invoke('wakatime:set-oauth-token', token),
  clearOAuthToken: () => ipcRenderer.invoke('wakatime:clear-oauth-token'),
  installCli: () => ipcRenderer.invoke('wakatime:install-cli'),
  refreshToday: () => ipcRenderer.invoke('wakatime:refresh-today'),
  healthCheck: () => ipcRenderer.invoke('wakatime:health-check'),
  onStatusChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      snapshot: WakaTimeStatusSnapshot
    ): void => {
      callback(snapshot)
    }
    ipcRenderer.on('wakatime:status-changed', listener)
    return () => {
      ipcRenderer.removeListener('wakatime:status-changed', listener)
    }
  }
}
