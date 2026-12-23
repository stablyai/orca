import { ipcRenderer } from 'electron'
import type { TeamApi } from '../../shared/team/contracts'

export const teamApi: TeamApi = {
  config: () => ipcRenderer.invoke('team:config'),
  call: (operation, input) => ipcRenderer.invoke('team:request', operation, input)
}
