import { ipcRenderer } from 'electron'
import type { CliVaultApi } from './cli-vault-api'

export const cliVaultApi: CliVaultApi = {
  getStatus: () => ipcRenderer.invoke('cliVault:getStatus'),
  getShieldStatus: () => ipcRenderer.invoke('cliVault:getShieldStatus'),
  setShieldEnabled: (args) => ipcRenderer.invoke('cliVault:setShieldEnabled', args),
  updateShieldConfig: (patch) => ipcRenderer.invoke('cliVault:updateShieldConfig', patch),
  pickDotenvFile: () => ipcRenderer.invoke('cliVault:pickDotenvFile'),
  list: () => ipcRenderer.invoke('cliVault:list'),
  importFromHost: (args) => ipcRenderer.invoke('cliVault:importFromHost', args),
  signIn: (args) => ipcRenderer.invoke('cliVault:signIn', args),
  update: (args) => ipcRenderer.invoke('cliVault:update', args),
  resyncFromHost: (args) => ipcRenderer.invoke('cliVault:resyncFromHost', args),
  delete: (args) => ipcRenderer.invoke('cliVault:delete', args),
  listAudit: (args) => ipcRenderer.invoke('cliVault:listAudit', args),
  getGlobalSecrets: () => ipcRenderer.invoke('cliVault:getGlobalSecrets'),
  saveGlobalEnvVars: (args) => ipcRenderer.invoke('cliVault:saveGlobalEnvVars', args),
  saveGlobalSecretDeclarations: (args) =>
    ipcRenderer.invoke('cliVault:saveGlobalSecretDeclarations', args),
  setGlobalSecretBinding: (args) => ipcRenderer.invoke('cliVault:setGlobalSecretBinding', args),
  deleteGlobalSecretBinding: (args) =>
    ipcRenderer.invoke('cliVault:deleteGlobalSecretBinding', args)
}
