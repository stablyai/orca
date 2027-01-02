import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const projectsApi = {
  list: () => ipcRenderer.invoke('projects:list'),
  getMemberBaseRefDefault: (args) => ipcRenderer.invoke('projects:getMemberBaseRefDefault', args),
  searchMemberBaseRefDetails: (args) =>
    ipcRenderer.invoke('projects:searchMemberBaseRefDetails', args),
  create: (args) => ipcRenderer.invoke('projects:create', args),
  deleteStandalone: (args) => ipcRenderer.invoke('projects:deleteStandalone', args),
  update: (args) => ipcRenderer.invoke('projects:update', args),
  getMultiRepoStatus: (args) => ipcRenderer.invoke('projects:getMultiRepoStatus', args),
  listSecretBindings: (args) => ipcRenderer.invoke('projects:listSecretBindings', args),
  setSecretBinding: (args) => ipcRenderer.invoke('projects:setSecretBinding', args),
  deleteSecretBinding: (args) => ipcRenderer.invoke('projects:deleteSecretBinding', args),
  probeMemberPath: (args) => ipcRenderer.invoke('projects:probeMemberPath', args),
  checkSecretsReadiness: (args) => ipcRenderer.invoke('projects:checkSecretsReadiness', args),
  commitCompanionMember: (args) => ipcRenderer.invoke('projects:commitCompanionMember', args),
  pushCompanionMember: (args) => ipcRenderer.invoke('projects:pushCompanionMember', args),
  getCompanionFileDiff: (args) => ipcRenderer.invoke('projects:getCompanionFileDiff', args),
  listHostSetups: () => ipcRenderer.invoke('projectHostSetups:list'),
  createHostSetup: (args) => ipcRenderer.invoke('projectHostSetups:create', args),
  setupExistingFolder: (args) => ipcRenderer.invoke('projectHostSetups:setupExistingFolder', args),
  updateHostSetup: (args) => ipcRenderer.invoke('projectHostSetups:update', args),
  deleteHostSetup: (args) => ipcRenderer.invoke('projectHostSetups:delete', args)
} satisfies PreloadApi['projects']
