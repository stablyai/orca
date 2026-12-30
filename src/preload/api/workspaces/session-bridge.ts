import type { BackendDesktopOverlayPatch } from '#shared/backend/backend-desktop-state-ipc-channels'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '#shared/backend/desktop-core-owner-switch'
import {
  BACKEND_CONNECTION_CHANGED,
  type BackendConnectionStatus
} from '#shared/backend/backend-service-constants'
import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import { subscribeToIpc } from '../subscribe-to-ipc'

type SaveOverlay = NonNullable<PreloadApi['session']['savePureClientDesktopOverlay']>

type OverlayChange = [string, BackendDesktopOverlayPatch]

// A tab leaving with its text is a handoff. Edits on its two sides can be independent copies.
function enqueue(waiting: OverlayChange[], id: string, patch: BackendDesktopOverlayPatch): void {
  const texts = new Set(Object.keys(patch.draftsSet ?? {}))
  const ended = new Set(patch.draftsEnded)
  for (const key of patch.draftsRemove ?? []) {
    if (!ended.has(key)) {
      texts.delete(key)
    }
  }
  for (let index = waiting.length - 1; index >= 0; index--) {
    const [server, previous] = waiting[index]!
    if (server !== id) {
      continue
    }
    const older = { ...previous }
    for (const [key, recovered] of Object.entries(previous.draftsRecovered ?? {})) {
      const next = patch.draftsRecovered?.[key]
      if (next) {
        patch = {
          ...patch,
          draftsRecovered: {
            ...patch.draftsRecovered,
            [key]: [...new Set([...recovered, ...next])]
          }
        }
      }
    }
    for (const field of [
      'draftsSet',
      'browserPagesSet',
      'browserTabMetaSet',
      'tabSelectionSet',
      'browserAnnotationsSet',
      'draftsRecovered'
    ] as const) {
      const values = older[field]
      if (!values || !patch[field]) {
        continue
      }
      const kept = Object.entries(values).filter(([key]) =>
        field === 'draftsSet' ? !texts.has(key) : !Object.hasOwn(patch[field]!, key)
      )
      if (kept.length) {
        Object.assign(older, { [field]: Object.fromEntries(kept) })
      } else {
        delete older[field]
      }
    }
    for (const key of previous.draftsRemove ?? []) {
      if (!previous.draftsEnded?.includes(key)) {
        texts.delete(key)
        ended.delete(key)
      }
    }
    for (const field of [
      'draftsRemove',
      'draftsEnded',
      'draftsRemovedHere',
      'browserPagesRemove',
      'browserTabMetaRemove',
      'browserAnnotationsRemove',
      'workspacesRemoved'
    ] as const) {
      const draft =
        field === 'draftsRemove' || field === 'draftsEnded' || field === 'draftsRemovedHere'
      if (!older[field] || (!draft && !patch[field])) {
        continue
      }
      const kept = older[field].filter((key) =>
        draft ? !ended.has(key) : !patch[field]!.includes(key)
      )
      if (kept.length) {
        Object.assign(older, { [field]: kept })
      } else {
        delete older[field]
      }
    }
    if (!older.draftsRemove && !older.browserPagesRemove && !older.browserAnnotationsRemove) {
      delete older.workspacesGone
    }
    if (Object.keys(older).length) {
      waiting[index] = [id, older]
    } else {
      waiting.splice(index, 1)
    }
  }
  waiting.push([id, patch])
}

export function queueOverlayChanges(
  send: SaveOverlay,
  onConnection: (changed: (connected?: boolean) => void) => void,
  onPageEnd?: (flush: () => void) => void
): SaveOverlay & { flush: () => Promise<boolean> } {
  const waiting: OverlayChange[] = []
  const startedByServer = new Map<string, Set<string>>()
  let active: OverlayChange | undefined
  let sending = false
  let connected = true
  let generation = 0
  let delay = 500
  let timer: ReturnType<typeof setTimeout> | undefined
  let completion: PromiseWithResolvers<void> | undefined

  async function flush(): Promise<boolean> {
    if (!active && !waiting.length) {
      return true
    }
    if (!connected) {
      return false
    }
    const result = (completion ??= Promise.withResolvers<void>())
    void drain()
    return result.promise.then(
      () => true,
      () => false
    )
  }

  async function drain(): Promise<void> {
    clearTimeout(timer)
    if (sending || !connected) {
      return
    }
    sending = true
    while (connected && (active ??= waiting.shift())) {
      const attempt = generation
      try {
        await send(...active)
      } catch (error) {
        if (attempt !== generation && connected) {
          continue
        }
        sending = false
        if (connected) {
          completion?.reject(error)
          completion = undefined
          timer = setTimeout(() => void drain(), delay)
          delay = Math.min(30_000, delay * 2)
        }
        return
      }
      active = undefined
      delay = 500
    }
    sending = false
    if (!waiting.length && !active) {
      completion?.resolve()
      completion = undefined
    }
  }
  onConnection((online = true) => {
    connected = online
    generation++
    if (!connected && sending) {
      completion?.reject(new Error('Backend disconnected during overlay save'))
      completion = undefined
    }
    void drain()
  })
  onPageEnd?.(() => {
    connected = false
    clearTimeout(timer)
    if (!sending && active) {
      waiting.unshift(active)
    }
    active = undefined
    for (const change of waiting.splice(0)) {
      void send(...change).catch(() => {})
    }
  })
  const save: SaveOverlay = (id, patch) => {
    const started = startedByServer.get(id) ?? new Set<string>()
    const removedHere = patch.draftsRemove?.filter((key) => started.delete(key))
    for (const [key, draft] of Object.entries(patch.draftsSet ?? {})) {
      if (draft.startedHere) {
        started.add(key)
      } else {
        started.delete(key)
      }
    }
    if (started.size) {
      startedByServer.set(id, started)
    } else {
      startedByServer.delete(id)
    }
    enqueue(waiting, id, removedHere?.length ? { ...patch, draftsRemovedHere: removedHere } : patch)
    const result = (completion ??= Promise.withResolvers<void>())
    void drain()
    return result.promise
  }
  return Object.assign(save, { flush })
}

const saveOverlay: SaveOverlay = (id, patch) =>
  ipcRenderer.invoke('session:save-pure-client-desktop-overlay', id, patch)

const queuedOverlay = ORCA_DESKTOP_CORE_OWNER_IS_BACKEND
  ? queueOverlayChanges(
      saveOverlay,
      (resume) => {
        ipcRenderer.on(BACKEND_CONNECTION_CHANGED, (_event, state: BackendConnectionStatus) => {
          resume(state.connected)
        })
      },
      (flush) => window.addEventListener('pagehide', flush, { once: true })
    )
  : undefined

export const sessionApi = {
  get: (hostId, options) => ipcRenderer.invoke('session:get', hostId, options),
  listHostIds: () => ipcRenderer.invoke('session:list-host-ids'),
  set: (args, hostId, options) => ipcRenderer.invoke('session:set', args, hostId, options),
  patch: (args, hostId, view) => ipcRenderer.invoke('session:patch', args, hostId, view),
  patchEntries: (args, hostId, view) =>
    ipcRenderer.invoke('session:patch-entries', args, hostId, view),
  editBrowserHistory: (edit) => ipcRenderer.invoke('session:edit-browser-history', edit),
  onBrowserHistoryEdited: (callback) =>
    subscribeToIpc('session:browser-history-edited', (_event, edit) => callback(edit)),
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
  savePureClientDesktopOverlay: queuedOverlay ?? saveOverlay,
  flushPureClientDesktopOverlay: queuedOverlay?.flush,
  forgetRecoveredTexts: (texts) => ipcRenderer.invoke('session:forget-recovered-texts', texts),
  readTerminalScrollback: (args) => ipcRenderer.invoke('session:read-terminal-scrollback', args)
} satisfies PreloadApi['session']
