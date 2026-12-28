import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { KeybindingActionId, KeybindingFileSnapshot } from '../../../shared/keybindings/types'
import type { PreloadApi } from '../../api-types'

export const keybindingsApi = {
  get: (): Promise<KeybindingFileSnapshot> => ipcRenderer.invoke('keybindings:get'),
  ensureFile: (): Promise<KeybindingFileSnapshot> => ipcRenderer.invoke('keybindings:ensureFile'),
  setAction: (args: {
    actionId: KeybindingActionId
    bindings: string[] | null
  }): Promise<KeybindingFileSnapshot> => ipcRenderer.invoke('keybindings:setAction', args),
  reload: (): Promise<KeybindingFileSnapshot> => ipcRenderer.invoke('keybindings:reload'),
  setUnavailableActionIds: (args: {
    actionIds: readonly KeybindingActionId[]
  }): Promise<KeybindingFileSnapshot | null> =>
    ipcRenderer.invoke('keybindings:setUnavailableActionIds', args),
  openFile: (): Promise<KeybindingFileSnapshot> => ipcRenderer.invoke('keybindings:openFile'),
  revealFile: (): Promise<KeybindingFileSnapshot> => ipcRenderer.invoke('keybindings:revealFile'),
  onChanged: (callback: (snapshot: KeybindingFileSnapshot) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: KeybindingFileSnapshot): void =>
      callback(snapshot)
    return subscribeToIpc('keybindings:changed', listener)
  }
} satisfies PreloadApi['keybindings']
