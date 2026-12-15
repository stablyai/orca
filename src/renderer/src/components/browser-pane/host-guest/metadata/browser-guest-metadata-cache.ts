import { readBrowserGuestId } from './browser-guest-id'
export { readBrowserGuestId } from './browser-guest-id'
import { redactBrowserMetadata } from '../../../../../../shared/browser/browser-metadata-redaction'
import type { BrowserGuestMetadata } from '../../../../../../shared/browser/guest-lifecycle/browser-guest-metadata'
import {
  WAKE_PRESENTATION_HOLD_MS,
  isGuestPresentationPreserved,
  syncPresentationOnEvent,
  syncPresentationOnRefresh,
  type PresentationState
} from './browser-guest-metadata-url'

type Listener = (state: BrowserGuestMetadata | null) => void
type GuestMetadataEntry = PresentationState & {
  browserPageId?: string
  stopObserving?: () => void
}
const guests = new Map<number, GuestMetadataEntry>()
const listeners = new Map<number, Set<Listener>>()
const initialReads = new Map<number, Promise<void>>()
const guestRetirements = new WeakMap<Electron.WebviewTag, () => void>()

function notifyGuest(id: number, entry: GuestMetadataEntry, state: BrowserGuestMetadata): void {
  listeners.get(id)?.forEach((listener) => {
    if (guests.get(id) === entry && entry.applicable && entry.state?.revision === state.revision) {
      listener(state)
    }
  })
}

function retireGuest(id: number, expected?: GuestMetadataEntry): void {
  const entry = guests.get(id)
  if (expected && entry !== expected) {
    return
  }
  const subscribers = listeners.get(id)
  guests.delete(id)
  initialReads.delete(id)
  entry?.stopObserving?.()
  // oxlint-disable-next-line unicorn/no-useless-spread -- Retirement callbacks can subscribe or dispose synchronously.
  for (const listener of [...(subscribers ?? [])]) {
    if (subscribers?.has(listener)) {
      listener(null)
    }
  }
}

function observeGuestDeath(
  id: number,
  webview: Electron.WebviewTag,
  entry: GuestMetadataEntry
): void {
  if (entry.stopObserving) {
    return
  }
  guestRetirements.get(webview)?.()
  const onDestroyed = (): void => retireGuest(id, entry)
  webview.addEventListener('destroyed', onDestroyed)
  guestRetirements.set(webview, onDestroyed)
  entry.stopObserving = () => {
    webview.removeEventListener('destroyed', onDestroyed)
    if (guestRetirements.get(webview) === onDestroyed) {
      guestRetirements.delete(webview)
    }
    delete entry.stopObserving
  }
}

export function retireBrowserGuestMetadata(
  webview: Electron.WebviewTag,
  knownId?: number | null
): void {
  const retire = guestRetirements.get(webview)
  if (retire) {
    retire()
    return
  }
  const id = knownId ?? readBrowserGuestId(webview)
  if (id !== null) {
    retireGuest(id)
  }
}

function refreshGuest(id: number, browserPageId: string): void {
  if (initialReads.has(id)) {
    return
  }
  const request = Promise.resolve()
    .then(() => window.api.browser.getGuestMetadata({ browserPageId, webContentsId: id }))
    .then((received) => {
      const state = received ? redactBrowserMetadata(received) : received
      if (initialReads.get(id) !== request) {
        return
      }
      initialReads.delete(id)
      if (state === null || state?.kind === 'retired') {
        retireGuest(id)
        return
      }
      if (!state) {
        return
      }
      const entry = guests.get(id) ?? { browserPageId, applicable: true }
      const wasApplicable = entry.applicable
      const previous = entry.state
      if (!previous || previous.revision < state.revision) {
        entry.state = state
      }
      const selected = entry.state ?? state
      entry.browserPageId = browserPageId
      entry.applicable = true
      syncPresentationOnRefresh(entry, selected)
      guests.set(id, entry)
      if (!wasApplicable || !previous || previous.revision < state.revision) {
        notifyGuest(id, entry, { ...selected, kind: 'snapshot' })
      }
    })
    .catch(() => {})
    .finally(() => {
      if (initialReads.get(id) === request) {
        initialReads.delete(id)
      }
    })
  initialReads.set(id, request)
}

export function refreshBrowserGuestMetadata(
  browserPageId: string,
  webview: Electron.WebviewTag
): void {
  const id = readBrowserGuestId(webview)
  if (id === null) {
    return
  }
  const entry = Object.assign(guests.get(id) ?? {}, { browserPageId, applicable: false })
  guests.set(id, entry)
  observeGuestDeath(id, webview, entry)
  initialReads.delete(id)
  refreshGuest(id, browserPageId)
}

export function acceptBrowserGuestMetadata(state: BrowserGuestMetadata): void {
  state = redactBrowserMetadata(state)
  const id = state.webContentsId
  const entry = guests.get(id) ?? { browserPageId: state.browserPageId, applicable: true }
  if (entry.state && entry.state.revision >= state.revision) {
    return
  }
  if (state.kind === 'retired') {
    retireGuest(id)
    return
  }
  entry.state = state
  entry.browserPageId = state.browserPageId
  syncPresentationOnEvent(entry, state)
  guests.set(id, entry)
  if (entry.applicable) {
    notifyGuest(id, entry, state)
  } else if (state.kind !== 'title') {
    refreshGuest(id, state.browserPageId)
  }
}

function armPresentationRequest(webview: Electron.WebviewTag, id: number, wakeHoldMs?: number) {
  const receipt = {}
  const entry = guests.get(id) ?? { applicable: false }
  entry.applicable = false
  entry.presentationRequest = receipt
  if (wakeHoldMs !== undefined) {
    entry.wakeHoldUntil = performance.now() + wakeHoldMs
  } else {
    delete entry.wakeHoldUntil
  }
  guests.set(id, entry)
  observeGuestDeath(id, webview, entry)
  initialReads.delete(id)
  return receipt
}

export function issueBrowserGuestNavigation<T>(
  webview: Electron.WebviewTag | null | undefined,
  issue: (guest: Electron.WebviewTag) => T
): T | undefined {
  if (!webview || webview.dataset.orcaAttachWaiting) {
    return undefined
  }
  const id = readBrowserGuestId(webview)
  const result = issue(webview)
  if (id === null) {
    return result
  }
  const receipt = armPresentationRequest(webview, id)
  const pageId = guests.get(id)?.browserPageId
  if (pageId) {
    refreshGuest(id, pageId)
  }
  if (result instanceof Promise) {
    void result.catch(() => {
      const current = guests.get(id)
      if (current?.presentationRequest === receipt) {
        delete current.presentationRequest
        delete current.wakeHoldUntil
      }
    })
  }
  return result
}

export function preserveBrowserGuestRequestedDocument(webview: Electron.WebviewTag): void {
  const id = readBrowserGuestId(webview)
  if (id !== null) {
    armPresentationRequest(webview, id, WAKE_PRESENTATION_HOLD_MS)
  }
}

export function browserGuestPreservesRequestedDocument(
  webview: Electron.WebviewTag,
  observedUrl: string,
  requestedUrl: string
): boolean {
  const id = readBrowserGuestId(webview)
  return isGuestPresentationPreserved(
    id === null ? undefined : guests.get(id),
    observedUrl,
    requestedUrl
  )
}

export function clearBrowserGuestMetadata(): void {
  // oxlint-disable-next-line unicorn/no-useless-spread -- Terminal callbacks may create successor entries.
  for (const id of [...guests.keys()]) {
    retireGuest(id)
  }
  initialReads.clear()
}

export function cachedBrowserGuestMetadata(
  webview: Electron.WebviewTag
): BrowserGuestMetadata | undefined {
  const id = readBrowserGuestId(webview)
  return id === null ? undefined : guests.get(id)?.state
}

export function subscribeBrowserGuestMetadata(
  browserPageId: string,
  webview: Electron.WebviewTag,
  listener: Listener
): () => void {
  let guestId: number | null = null
  let disposed = false
  let unsubscribe = (): void => {}
  const bind = (): void => {
    if (disposed) {
      return
    }
    const id = readBrowserGuestId(webview)
    if (id === null) {
      return
    }
    if (id === guestId) {
      const entry = guests.get(id)
      if (!entry?.applicable || !entry.state) {
        refreshGuest(id, browserPageId)
      }
      return
    }
    unsubscribe()
    if (guestId !== null) {
      retireGuest(guestId)
    }
    guestId = id
    const onState: Listener = (state) => {
      if (!state || (readBrowserGuestId(webview) === id && state.browserPageId === browserPageId)) {
        listener(state)
      }
    }
    let subscribers = listeners.get(id)
    if (!subscribers) {
      subscribers = new Set()
      listeners.set(id, subscribers)
    }
    subscribers.add(onState)
    unsubscribe = () => {
      subscribers.delete(onState)
      if (!subscribers.size && listeners.get(id) === subscribers) {
        listeners.delete(id)
      }
    }
    const entry = guests.get(id) ?? { applicable: true }
    entry.browserPageId = browserPageId
    guests.set(id, entry)
    observeGuestDeath(id, webview, entry)
    if (entry.applicable && entry.state) {
      onState({ ...entry.state, kind: 'snapshot' })
    } else {
      refreshGuest(id, browserPageId)
    }
  }
  webview.addEventListener('did-attach', bind)
  webview.addEventListener('dom-ready', bind)
  bind()
  return () => {
    disposed = true
    unsubscribe()
    webview.removeEventListener('did-attach', bind)
    webview.removeEventListener('dom-ready', bind)
  }
}
