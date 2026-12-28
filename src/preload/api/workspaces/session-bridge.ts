import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '#shared/backend/desktop-core-owner-switch'
import {
  BACKEND_CONNECTION_CHANGED,
  type BackendConnectionStatus
} from '#shared/backend/backend-service-constants'
import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

type SaveOverlay = NonNullable<PreloadApi['session']['savePureClientDesktopOverlay']>

export function queueOverlayChanges(
  send: SaveOverlay,
  onReturn: (resume: () => void) => void
): SaveOverlay {
  let returned = Promise.withResolvers<void>()
  onReturn(() => {
    returned.resolve()
    returned = Promise.withResolvers<void>()
  })
  const pending: { args: Parameters<SaveOverlay>; done: () => void }[] = []
  async function drain(): Promise<void> {
    while (pending.length) {
      const first = pending[0]!
      // Capture before sending. A new core can arrive before the old call rejects.
      const recovery = returned.promise
      try {
        await send(...first.args)
      } catch {
        await recovery
        continue
      }
      pending.shift()
      first.done()
    }
  }
  return (...args) =>
    new Promise<void>((done) => {
      pending.push({ args, done })
      if (pending.length === 1) {
        void drain()
      }
    })
}

const saveOverlay: SaveOverlay = (id, patch) =>
  ipcRenderer.invoke('session:save-pure-client-desktop-overlay', id, patch)

export const sessionApi = {
  get: (hostId, options) => ipcRenderer.invoke('session:get', hostId, options),
  listHostIds: () => ipcRenderer.invoke('session:list-host-ids'),
  set: (args, hostId, options) => ipcRenderer.invoke('session:set', args, hostId, options),
  patch: (args, hostId, view) => ipcRenderer.invoke('session:patch', args, hostId, view),
  patchEntries: (args, hostId, view) =>
    ipcRenderer.invoke('session:patch-entries', args, hostId, view),
  closeTerminalSurface: (args) => ipcRenderer.invoke('session:close-terminal-surface', args),
  flush: (options) => ipcRenderer.invoke('session:flush', options),
  confirmRehydration: (hostId, workspaceKeys) =>
    ipcRenderer.invoke('session:confirm-rehydration', hostId, workspaceKeys),
  releaseRehydrationBarrier: (hostId) =>
    ipcRenderer.invoke('session:release-rehydration-barrier', hostId),
  setPureClientFrozen: (environmentId, frozen) =>
    ipcRenderer.invoke('session:set-pure-client-frozen', environmentId, frozen),
  onPureClientFrozenChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { environmentId: string; frozen: boolean }
    ) => {
      callback(payload)
    }
    ipcRenderer.on('session:pure-client-frozen-changed', listener)
    return () => {
      ipcRenderer.removeListener('session:pure-client-frozen-changed', listener)
    }
  },
  listPureClientFrozen: () => ipcRenderer.invoke('session:list-pure-client-frozen'),
  listUnsavedServerFiles: (environmentId) =>
    ipcRenderer.invoke('session:list-unsaved-server-files', environmentId),
  savePureClientDesktopOverlay: ORCA_DESKTOP_CORE_OWNER_IS_BACKEND
    ? queueOverlayChanges(saveOverlay, (resume) => {
        ipcRenderer.on(BACKEND_CONNECTION_CHANGED, (_event, state: BackendConnectionStatus) => {
          if (state.connected) {
            resume()
          }
        })
      })
    : saveOverlay,
  forgetRecoveredTexts: (texts) => ipcRenderer.invoke('session:forget-recovered-texts', texts),
  readTerminalScrollback: (args) => ipcRenderer.invoke('session:read-terminal-scrollback', args)
} satisfies PreloadApi['session']
