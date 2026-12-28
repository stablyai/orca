import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  BaseRefDefaultResult,
  BaseRefSearchResult
} from '../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  ProjectOrderFileState,
  RecordProjectOrderFileResult
} from '../../../shared/project-order-file/canonical-project-order'
import type { PreloadApi } from '../../api-types'

export const reposApi = {
  list: () => ipcRenderer.invoke('repos:list'),

  listWslMoved: () => ipcRenderer.invoke('repos:listWslMoved'),

  listHostCatalogSnapshots: () => ipcRenderer.invoke('repos:listHostCatalogSnapshots'),

  add: (args) => ipcRenderer.invoke('repos:add', args),

  create: (args) => ipcRenderer.invoke('repos:create', args),

  isGitAvailable: (): Promise<boolean> => ipcRenderer.invoke('repos:isGitAvailable'),

  getDefaultCreateProjectParent: (): Promise<string> =>
    ipcRenderer.invoke('repos:getDefaultCreateProjectParent'),

  removeForHost: (args) => ipcRenderer.invoke('repos:removeForHost', args),

  reorder: (args) => ipcRenderer.invoke('repos:reorder', args),

  reorderForHost: (args) => ipcRenderer.invoke('repos:reorderForHost', args),

  getProjectOrderFile: (): Promise<ProjectOrderFileState> =>
    ipcRenderer.invoke('repos:getProjectOrderFile'),

  recordProjectOrderFile: (args: {
    orderedKeys: string[]
  }): Promise<RecordProjectOrderFileResult> =>
    ipcRenderer.invoke('repos:recordProjectOrderFile', args),

  onProjectOrderFileChanged: (callback: (state: ProjectOrderFileState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: ProjectOrderFileState) =>
      callback(state)
    ipcRenderer.on('repos:projectOrderFileChanged', listener)
    return () => ipcRenderer.removeListener('repos:projectOrderFileChanged', listener)
  },

  update: (args) => ipcRenderer.invoke('repos:update', args),

  pickFolder: () => ipcRenderer.invoke('repos:pickFolder'),

  pickFolders: () => ipcRenderer.invoke('repos:pickFolders'),

  pickDirectory: () => ipcRenderer.invoke('repos:pickDirectory'),

  clone: (args) => ipcRenderer.invoke('repos:clone', args),

  checkCloneTarget: (args) => ipcRenderer.invoke('repos:checkCloneTarget', args),

  cloneAbort: () => ipcRenderer.invoke('repos:cloneAbort'),

  onCloneProgress: (callback: (data: { phase: string; percent: number }) => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { phase: string; percent: number }
    ) => callback(data)
    return subscribeToIpc('repos:clone-progress', listener)
  },

  getBaseRefDefault: (args: {
    repoId: string
    hostId?: ExecutionHostId
    wakeWslDistro?: boolean
  }): Promise<BaseRefDefaultResult> => ipcRenderer.invoke('repos:getBaseRefDefault', args),

  searchBaseRefs: (args: {
    repoId: string
    query: string
    limit?: number
    hostId?: ExecutionHostId
    wakeWslDistro?: boolean
  }): Promise<string[]> => ipcRenderer.invoke('repos:searchBaseRefs', args),

  searchBaseRefDetails: (args: {
    wakeWslDistro?: boolean
    repoId: string
    query: string
    limit?: number
    hostId?: ExecutionHostId
  }): Promise<BaseRefSearchResult[]> => ipcRenderer.invoke('repos:searchBaseRefDetails', args),

  onChanged: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('repos:changed', listener)
  }
} satisfies PreloadApi['repos']
