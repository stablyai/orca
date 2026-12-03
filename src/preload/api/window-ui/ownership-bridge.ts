import { ipcRenderer } from 'electron'
import type {
  WindowOwnershipSnapshot,
  WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  OWNERSHIP_CHANGED_CHANNEL,
  OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
  OWNERSHIP_GET_CHANNEL,
  OWNERSHIP_SELECT_CHANNEL,
  parseWindowIdentityArguments,
  type WorkspaceCreatedElsewhereEvent
} from '../../../shared/window-ownership/window-ownership-ipc-types'
import type { WindowOwnershipApi } from './ownership-api'

const { windowKey, windowKind } = parseWindowIdentityArguments(process.argv)

export const ownershipApi: WindowOwnershipApi = {
  windowKey,
  windowKind,
  get: (): Promise<WindowOwnershipSnapshot> => ipcRenderer.invoke(OWNERSHIP_GET_CHANNEL),
  onChanged: (callback: (snapshot: WindowOwnershipSnapshot) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: WindowOwnershipSnapshot): void =>
      callback(snapshot)
    ipcRenderer.on(OWNERSHIP_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(OWNERSHIP_CHANGED_CHANNEL, listener)
  },
  select: (workspace: WorkspaceIdentity, options?: { focus?: boolean }): Promise<boolean> =>
    ipcRenderer.invoke(OWNERSHIP_SELECT_CHANNEL, {
      workspace,
      ...(options?.focus !== undefined ? { focus: options.focus } : {})
    }),
  onCreatedElsewhere: (callback: (event: WorkspaceCreatedElsewhereEvent) => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: WorkspaceCreatedElsewhereEvent
    ): void => callback(event)
    ipcRenderer.on(OWNERSHIP_CREATED_ELSEWHERE_CHANNEL, listener)
    return () => ipcRenderer.removeListener(OWNERSHIP_CREATED_ELSEWHERE_CHANNEL, listener)
  }
}
