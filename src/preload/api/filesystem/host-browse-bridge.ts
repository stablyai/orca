import { ipcRenderer } from 'electron'
import type { HostBrowseFsApi } from './host-browse-api'

export const hostBrowseFsApi: Required<HostBrowseFsApi> = {
  browseHostDir: (args) => ipcRenderer.invoke('fs:browseHostDir', args),
  resolveHostBrowseEntry: (args) => ipcRenderer.invoke('fs:resolveHostBrowseEntry', args)
}
