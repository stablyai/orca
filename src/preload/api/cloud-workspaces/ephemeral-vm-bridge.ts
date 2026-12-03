import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import { EPHEMERAL_VM_RUNTIMES_CHANGED_CHANNEL } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-events'
import {
  PENDING_VM_CHECKOUTS_CHANGED_CHANNEL,
  type PendingVmCheckout
} from '../../../shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'

export const ephemeralVmApi = {
  listRecipes: (args) => ipcRenderer.invoke('ephemeralVm:listRecipes', args),
  listRecipeCatalog: () => ipcRenderer.invoke('ephemeralVm:listRecipeCatalog'),
  listCredentialEnvNames: () => ipcRenderer.invoke('ephemeralVm:listCredentialEnvNames'),
  doctor: (args) => ipcRenderer.invoke('ephemeralVm:doctor', args),
  provision: (args) => ipcRenderer.invoke('ephemeralVm:provision', args),
  cancelProvision: (args) => ipcRenderer.invoke('ephemeralVm:cancelProvision', args),
  onProvisionEvent: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: { provisionId: string; stream: 'stdout' | 'stderr'; chunk: string }
    ): void => callback(event)
    ipcRenderer.on('ephemeralVm:provisionEvent', listener)
    return () => ipcRenderer.removeListener('ephemeralVm:provisionEvent', listener)
  },
  listRuntimes: () => ipcRenderer.invoke('ephemeralVm:listRuntimes'),
  attachWorkspace: (args) => ipcRenderer.invoke('ephemeralVm:attachWorkspace', args),
  resumeWorkspace: (args) => ipcRenderer.invoke('ephemeralVm:resumeWorkspace', args),
  suspendWorkspace: (args) => ipcRenderer.invoke('ephemeralVm:suspendWorkspace', args),
  onRuntimesChanged: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on(EPHEMERAL_VM_RUNTIMES_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(EPHEMERAL_VM_RUNTIMES_CHANGED_CHANNEL, listener)
  },
  cleanup: (args) => ipcRenderer.invoke('ephemeralVm:cleanup', args),
  stopCleanup: (args) => ipcRenderer.invoke('ephemeralVm:stopCleanup', args),
  forgetRuntime: (args) => ipcRenderer.invoke('ephemeralVm:forgetRuntime', args),
  getCleanupCommand: (args) => ipcRenderer.invoke('ephemeralVm:getCleanupCommand', args),
  publishPendingCheckouts: (checkouts) => {
    void ipcRenderer.invoke('ephemeralVm:publishPendingCheckouts', checkouts).catch(() => {})
  },
  listPendingCheckouts: () => ipcRenderer.invoke('ephemeralVm:listPendingCheckouts'),
  onPendingCheckoutsChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, checkouts: PendingVmCheckout[]): void =>
      callback(checkouts)
    ipcRenderer.on(PENDING_VM_CHECKOUTS_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(PENDING_VM_CHECKOUTS_CHANGED_CHANNEL, listener)
  },
  listOpenShellAccessRequests: () => ipcRenderer.invoke('ephemeralVm:listOpenShellAccessRequests'),
  decideOpenShellAccessRequest: (args) =>
    ipcRenderer.invoke('ephemeralVm:decideOpenShellAccessRequest', args),
  checkOpenShellSetup: (args) => ipcRenderer.invoke('ephemeralVm:checkOpenShellSetup', args)
} satisfies PreloadApi['ephemeralVm']
