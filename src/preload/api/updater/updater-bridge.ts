import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { QuitAndInstallAdmission, UpdateStatus } from '#shared/updater/update-status-types'
import type { KeepChangesSnapshot } from '#shared/updater/keep-changes-update'
import {
  prepareAndInvokeAppRestart,
  prepareAndInvokeUpdaterInstall
} from '../../renderer/restart/renderer-restart-wiring'
import { awaitBeforeUnloadCheckpoint, updaterQuitAbortRelay } from '../../renderer/renderer-runtime'
import type { PreloadApi } from '../../api-types'

export const updaterApi = {
  getStatus: () => ipcRenderer.invoke('updater:getStatus'),
  getVersion: () => ipcRenderer.invoke('updater:getVersion'),
  check: (options) => ipcRenderer.invoke('updater:check', options),
  download: () => ipcRenderer.invoke('updater:download'),
  isSelfBuilt: () => ipcRenderer.invoke('updater:isSelfBuilt'),
  dismissNudge: () => ipcRenderer.invoke('updater:dismissNudge'),
  dismissAvailableUpdate: () => ipcRenderer.invoke('updater:dismissAvailableUpdate'),
  snoozeRequiredUpdate: () => ipcRenderer.invoke('updater:snoozeRequiredUpdate'),
  getLinuxPackageInstallInstructions: () =>
    ipcRenderer.invoke('updater:getLinuxPackageInstallInstructions'),
  showLinuxPackage: () => ipcRenderer.invoke('updater:showLinuxPackage'),
  listBuilds: (channel, options) => ipcRenderer.invoke('updater:listBuilds', channel, options),
  quitAndInstall: (options): Promise<QuitAndInstallAdmission> =>
    prepareAndInvokeUpdaterInstall(
      window,
      updaterQuitAbortRelay,
      () => ipcRenderer.invoke('updater:quitAndInstall', options),
      awaitBeforeUnloadCheckpoint
    ),
  getInstallReadiness: (expectedVersion) =>
    ipcRenderer.invoke('updater:getInstallReadiness', expectedVersion),

  keepChanges: {
    get: () => ipcRenderer.invoke('updater:keepChanges:get'),
    act: (action) => {
      const invoke = (): Promise<void> => ipcRenderer.invoke('updater:keepChanges:act', action)
      return action.type === 'switch' || action.type === 'go-back'
        ? prepareAndInvokeAppRestart(window, invoke, awaitBeforeUnloadCheckpoint)
        : invoke()
    },
    onChange: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, snapshot: KeepChangesSnapshot) =>
        callback(snapshot)
      return subscribeToIpc('updater:keepChanges:changed', listener)
    }
  },

  onStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: UpdateStatus) => callback(status)
    return subscribeToIpc('updater:status', listener)
  },
  onClearDismissal: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    return subscribeToIpc('updater:clearDismissal', listener)
  }
} satisfies PreloadApi['updater']
