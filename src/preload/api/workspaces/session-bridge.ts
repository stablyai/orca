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

// Only a complete browser replacement supersedes a whole patch.
function replacesBrowserPatch(
  previous: BackendDesktopOverlayPatch,
  next: BackendDesktopOverlayPatch
): boolean {
  if (next.workspacesRemoved || Object.keys(previous).length !== 1) {
    return false
  }
  if (previous.browserAnnotationsRemove) {
    return previous.browserAnnotationsRemove.every((key) => next.browserAnnotationsSet?.[key])
  }
  for (const field of ['browserAnnotationsSet', 'browserTabMetaSet', 'browserPagesSet'] as const) {
    const values = previous[field]
    const updates = next[field]
    if (values && updates) {
      return Object.keys(values).every((key) => Object.hasOwn(updates, key))
    }
  }
  return false
}

// A clean tab repeats startedHere on every edit. A change of origin starts a new run.
function isBoundary(patch: BackendDesktopOverlayPatch, key: string, startedHere?: true): boolean {
  const file = patch.draftsSet?.[key]
  return Boolean(
    patch.draftsRemove?.includes(key) ||
    patch.draftsRecovered?.[key] ||
    patch.draftsEnded?.includes(key) ||
    patch.draftsRemovedHere?.includes(key) ||
    patch.workspacesRemoved?.length ||
    (file &&
      (file.startedHere !== startedHere ||
        file.strandedDrafts ||
        Object.entries(file).some(
          ([field, value]) => field !== 'startedHere' && typeof value === 'boolean'
        )))
  )
}

// Keep the first edit that establishes ownership and the last one the user sees.
function foldDraft(waiting: OverlayChange[], id: string, key: string, startedHere?: true): boolean {
  let latest = -1
  for (let index = waiting.length - 1; index >= 0; index--) {
    const [server, patch] = waiting[index]!
    if (server !== id) {
      continue
    }
    if (isBoundary(patch, key, startedHere)) {
      break
    }
    if (!patch.draftsSet?.[key]) {
      continue
    }
    if (latest === -1) {
      latest = index
      continue
    }
    const change = waiting[latest]!
    const { draftsSet, ...rest } = change[1]
    const kept = { ...draftsSet }
    delete kept[key]
    if (Object.keys(kept).length) {
      change[1] = { ...rest, draftsSet: kept }
    } else if (Object.keys(rest).length) {
      change[1] = rest
    } else {
      waiting.splice(latest, 1)
    }
    return true
  }
  return false
}

function enqueue(waiting: OverlayChange[], id: string, patch: BackendDesktopOverlayPatch): void {
  while (waiting.length) {
    const [server, previous] = waiting.at(-1)!
    if (server !== id || !replacesBrowserPatch(previous, patch)) {
      break
    }
    waiting.pop()
  }
  waiting.push([id, patch])
}

export function queueOverlayChanges(
  send: SaveOverlay,
  onConnection: (changed: (connected?: boolean) => void) => void,
  onPageEnd?: (flush: () => void) => void
): SaveOverlay & { flush: () => Promise<boolean> } {
  const waiting: OverlayChange[] = []
  const origins = new Map<string, Map<string, 'started' | 'folded'>>()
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
    const files = origins.get(id) ?? new Map<string, 'started' | 'folded'>()
    const removedHere = patch.draftsRemove?.filter((key) => files.get(key) === 'started')
    const folded = patch.draftsRemove?.filter((key) => files.get(key) === 'folded')
    for (const key of patch.draftsRemove ?? []) {
      files.delete(key)
    }
    for (const [key, draft] of Object.entries(patch.draftsSet ?? {})) {
      const compacted =
        !isBoundary(patch, key, draft.startedHere) && foldDraft(waiting, id, key, draft.startedHere)
      if (draft.startedHere) {
        files.set(key, 'started')
      } else if (compacted || files.get(key) === 'folded') {
        files.set(key, 'folded')
      } else {
        files.delete(key)
      }
    }
    if (files.size) {
      origins.set(id, files)
    } else {
      origins.delete(id)
    }
    enqueue(waiting, id, {
      ...patch,
      ...(removedHere?.length ? { draftsRemovedHere: removedHere } : {}),
      ...(folded?.length ? { draftsFolded: folded } : {})
    })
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
