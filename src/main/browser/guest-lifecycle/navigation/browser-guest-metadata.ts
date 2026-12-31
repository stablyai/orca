import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import type { BrowserLoadError } from '#shared/browser/workspaces/browser-workspace-types'
import type { BrowserGuestMetadata } from '#shared/browser/guest-lifecycle/browser-guest-metadata'
import { readGuestNavigationState } from './browser-guest-navigation-state'
import { isChromiumInternalErrorUrl } from '../manager/navigation/browser-main-frame-navigation'
import { isBrowserPageFirstLoadHeld } from '../../extensions/profile-sessions/browser-extension-page-start'

const projections = new WeakMap<
  Electron.WebContents,
  {
    read: () => BrowserGuestMetadata | null
    peek: () => BrowserGuestMetadata | null
    publish: () => void
  }
>()
const observers = new Set<(browserPageId: string) => void>()
const sessionHolds = new WeakSet<Electron.WebContents>()

export function setBrowserGuestSessionHold(guest: Electron.WebContents, held: boolean): void {
  if (held) {
    sessionHolds.add(guest)
  } else {
    sessionHolds.delete(guest)
  }
  publishBrowserGuestMetadata(guest)
}

/** Every page whose guest details change, whichever window shows it, if any does. */
export function observeBrowserGuestMetadata(observer: (browserPageId: string) => void): () => void {
  observers.add(observer)
  return () => observers.delete(observer)
}

export function notifyBrowserGuestMetadataObservers(browserPageId: string): void {
  for (const observer of observers) {
    observer(browserPageId)
  }
}

/** The last observed details, without announcing a new revision to the window. */
export function peekBrowserGuestMetadata(guest: Electron.WebContents): BrowserGuestMetadata | null {
  return projections.get(guest)?.peek() ?? null
}

export function readBrowserGuestMetadata(guest: Electron.WebContents): BrowserGuestMetadata | null {
  return projections.get(guest)?.read() ?? null
}

export function publishBrowserGuestMetadata(guest: Electron.WebContents): void {
  projections.get(guest)?.publish()
}

export function installBrowserGuestMetadata({
  guest,
  resolveOwner,
  readLoadError,
  hasCertificateFailure,
  reportErrorPage,
  send
}: {
  guest: Electron.WebContents
  resolveOwner: () => string | undefined
  readLoadError: () => BrowserLoadError | null
  hasCertificateFailure: () => boolean
  reportErrorPage: () => void
  send: (state: BrowserGuestMetadata) => void
}): () => void {
  let revision = 0
  let navigationRevision = 0
  let entryIndex = guest.navigationHistory.getActiveIndex()
  let replacedEntry = false
  let committedUrl = isChromiumInternalErrorUrl(guest.getURL())
    ? ''
    : redactKagiSessionToken(guest.getURL())
  let title = committedUrl ? redactKagiSessionToken(guest.getTitle()) : ''
  let loading = guest.isLoadingMainFrame() || isBrowserPageFirstLoadHeld(guest)
  let previous: BrowserGuestMetadata | null = null
  const read = (kind: BrowserGuestMetadata['kind'] = 'snapshot'): BrowserGuestMetadata | null => {
    const browserPageId = resolveOwner()
    if (!browserPageId || guest.isDestroyed()) {
      return null
    }
    const errorPage = isChromiumInternalErrorUrl(guest.getURL())
    return {
      browserPageId,
      webContentsId: guest.id,
      revision,
      navigationRevision,
      kind,
      url: committedUrl,
      title,
      loading: loading || sessionHolds.has(guest),
      errorPage,
      loadError: redactBrowserMetadata({ loadError: readLoadError() }).loadError,
      hasCertificateFailure: hasCertificateFailure(),
      replacedEntry,
      ...readGuestNavigationState(guest)
    }
  }
  const publish = (
    kind: BrowserGuestMetadata['kind'] = 'snapshot'
  ): BrowserGuestMetadata | null => {
    const next = read(kind)
    if (!next) {
      return null
    }
    if (
      previous &&
      kind !== 'snapshot' &&
      kind !== 'stop' &&
      kind !== 'failure' &&
      next.browserPageId === previous.browserPageId &&
      next.url === previous.url &&
      next.title === previous.title &&
      next.loading === previous.loading &&
      next.errorPage === previous.errorPage &&
      next.loadError === previous.loadError &&
      next.hasCertificateFailure === previous.hasCertificateFailure &&
      next.canGoBack === previous.canGoBack &&
      next.canGoForward === previous.canGoForward &&
      next.navigationRevision === previous.navigationRevision
    ) {
      return previous
    }
    next.revision = ++revision
    previous = next
    send(next)
    notifyBrowserGuestMetadataObservers(next.browserPageId)
    return next
  }
  const onNavigate = (_event: Electron.Event, url: string): void => {
    if (isChromiumInternalErrorUrl(url)) {
      return
    }
    committedUrl = redactKagiSessionToken(url)
    title = redactKagiSessionToken(guest.getTitle())
    navigationRevision++
    entryIndex = guest.navigationHistory.getActiveIndex()
    replacedEntry = false
    publish('navigation')
  }
  const onInPage = (_event: Electron.Event, url: string, isMainFrame: boolean): void => {
    const index = guest.navigationHistory.getActiveIndex()
    const keptEntry = index === entryIndex
    // Subframe pushes move the shared index too, so track it before ignoring them.
    entryIndex = index
    if (!isMainFrame || isChromiumInternalErrorUrl(url)) {
      return
    }
    committedUrl = redactKagiSessionToken(url)
    title = redactKagiSessionToken(guest.getTitle())
    navigationRevision++
    replacedEntry = keptEntry
    publish('in-page')
  }
  const onTitle = (_event: Electron.Event, nextTitle: string): void => {
    if (isChromiumInternalErrorUrl(guest.getURL())) {
      return
    }
    title = redactKagiSessionToken(nextTitle)
    publish('title')
  }
  const onStart = (
    _event: Electron.Event,
    url: string,
    isInPlace: boolean,
    isMainFrame: boolean
  ): void => {
    if (!isMainFrame || isInPlace || isChromiumInternalErrorUrl(url)) {
      return
    }
    loading = true
    publish('start')
    // Loading was already announced, before the guest had named where it is going.
    const browserPageId = resolveOwner()
    if (browserPageId) {
      notifyBrowserGuestMetadataObservers(browserPageId)
    }
  }
  const onStartLoading = (): void => {
    if (guest.isLoadingMainFrame() && !isChromiumInternalErrorUrl(guest.getURL())) {
      loading = true
      publish('start')
    }
  }
  const onStop = (): void => {
    if (
      isChromiumInternalErrorUrl(guest.getURL()) &&
      !readLoadError() &&
      !hasCertificateFailure()
    ) {
      reportErrorPage()
    }
    loading = false
    publish('stop')
  }
  const onFail = (
    _event: Electron.Event,
    code: number,
    _description: string,
    _url: string,
    isMainFrame: boolean
  ): void => {
    if (!isMainFrame || code === -3) {
      return
    }
    loading = false
    publish('failure')
  }
  projections.set(guest, {
    read: () => {
      if (guest.isDestroyed()) {
        return null
      }
      loading = guest.isLoadingMainFrame() || isBrowserPageFirstLoadHeld(guest)
      return publish()
    },
    peek: () => read(),
    publish: () => {
      publish()
    }
  })
  guest.on('did-navigate', onNavigate)
  guest.on('did-navigate-in-page', onInPage)
  guest.on('page-title-updated', onTitle)
  guest.on('did-start-navigation', onStart)
  guest.on('did-start-loading', onStartLoading)
  guest.on('did-stop-loading', onStop)
  guest.on('did-fail-load', onFail)
  return () => {
    if (previous) {
      send({ ...previous, revision: ++revision, kind: 'retired', loading: false })
    }
    projections.delete(guest)
    guest.off('did-navigate', onNavigate)
    guest.off('did-navigate-in-page', onInPage)
    guest.off('page-title-updated', onTitle)
    guest.off('did-start-navigation', onStart)
    guest.off('did-start-loading', onStartLoading)
    guest.off('did-stop-loading', onStop)
    guest.off('did-fail-load', onFail)
  }
}
