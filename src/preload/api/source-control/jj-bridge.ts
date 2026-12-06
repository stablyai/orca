import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const jjApi = {
  workspaceState: (args) => ipcRenderer.invoke('jj:workspaceState', args),
  refreshWorkspace: (args) => ipcRenderer.invoke('jj:refreshWorkspace', args)
} satisfies PreloadApi['jj']
