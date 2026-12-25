import { app } from 'electron'
import { browserPageAttachFailureReason } from '../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  holdWebviewFirstLoadForExtensionsIfLoaded,
  observeBrowserExtensionGuestIfLoaded
} from '../../browser/extensions/browser-extension-runtime-hooks'
import { isBrowserExtensionSupportEnabled } from '../../browser/extensions/browser-extension-support'
import {
  discardPendingBrowserPageAttach,
  cancelAdmittedBrowserPageAttach,
  guestLoads,
  startBrowserPageAttach
} from '../../browser/guest-lifecycle/browser-page-attach'
import { observeBrowserPageHistoryRestore } from '../../browser/guest-lifecycle/browser-page-history-restore'
import { pages, type Page } from '../../browser/guest-lifecycle/browser-page-memory-state'
import { setBrowserGuestSessionHold } from '../../browser/guest-lifecycle/navigation/browser-guest-metadata'
import {
  CookieClearInProgress,
  CookieRestoreTimeout
} from '../../browser/sessions/profiles/browser-session-lazy-init-state'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'

type WebviewSessionInit = {
  embedder: Electron.WebContents
  params: Record<string, string>
  partition: string
  attachArgument: string | null
  extensionProfileId: string | null
  isProfilePartition: boolean
}

export function gateWebviewAttachForSessionInit(args: WebviewSessionInit): boolean {
  const resolved = resolveWebviewSessionReady(args)
  if (resolved.blocked) {
    const blockedPageId = args.attachArgument
      ? cancelAdmittedBrowserPageAttach(args.attachArgument)
      : null
    if (blockedPageId && !args.embedder.isDestroyed()) {
      args.embedder.send('browser:attach-failed', {
        browserPageId: blockedPageId,
        attachToken: args.attachArgument
      })
    }
    return false
  }
  if (resolved.ready) {
    holdWebviewFirstLoadUntilReady(args, resolved.ready)
  } else if (args.extensionProfileId) {
    void browserSessionRegistry.attachExtensions(args.extensionProfileId)
    holdWebviewFirstLoadForExtensionsIfLoaded(args.embedder, args.extensionProfileId, args.params)
  }
  return true
}

/** Materializes deferred profile policies or returns pending cookie-restore readiness for profile partitions. */
function resolveWebviewSessionReady(args: {
  partition: string
  isProfilePartition: boolean
}): { blocked: true } | { blocked: false; ready: Promise<void> | null } {
  const { partition, isProfilePartition } = args
  if (isProfilePartition) {
    if (!browserSessionRegistry.isPartitionDeferred(partition)) {
      return { blocked: false, ready: browserSessionRegistry.whenSessionInitializing(partition) }
    }
    const ready = browserSessionRegistry.ensureSessionInitialized(partition)
    if (browserSessionRegistry.isPartitionDeferred(partition)) {
      void ready.catch(() => {})
      return { blocked: true }
    }
    return { blocked: false, ready }
  }
  return { blocked: false, ready: null }
}

// Commands can find the registered guest before startBrowserPageAttach installs its load promise.
function holdGuestLoad(guest: Electron.WebContents): PromiseWithResolvers<void> {
  const ready = Promise.withResolvers<void>()
  void ready.promise.catch(() => {})
  guestLoads.set(guest, ready.promise)
  return ready
}

function discardStoppedAttach(guest: Electron.WebContents): boolean {
  const pageId = discardPendingBrowserPageAttach(guest)
  const page = pageId && pages.get(pageId)
  if (!pageId || !page) {
    return false
  }
  restoreHistoryOnNextLoad(pageId, page, guest)
  return true
}

function restoreHistoryOnNextLoad(pageId: string, page: Page, guest: Electron.WebContents): void {
  const snapshot = page.history
  const { loadURL } = guest
  guest.loadURL = (url, options) => {
    guest.loadURL = loadURL
    if (pages.get(pageId) !== page || page.guest !== guest || page.history !== snapshot) {
      return guest.loadURL(url, options)
    }
    observeBrowserPageHistoryRestore(pageId, page, guest)
    let retry = snapshot ? guest.navigationHistory.restore(snapshot) : guest.loadURL(url, options)
    // Reloading the selected entry a second time would truncate its forward list.
    if (snapshot && url !== snapshot.entries[snapshot.index].url) {
      void retry.catch(() => {})
      retry = guest.loadURL(url, options)
    }
    guestLoads.set(guest, retry)
    return retry.finally(() => {
      if (guestLoads.get(guest) === retry) {
        guestLoads.delete(guest)
      }
    })
  }
}

// Electron forwards webview.loadURL to the guest. Queue it before Chromium starts the request.
function holdPageNavigation(
  guest: Electron.WebContents
): (start: boolean, error?: unknown) => void {
  const { loadURL, stop } = guest
  let held: PromiseWithResolvers<void> | undefined = holdGuestLoad(guest)
  setBrowserGuestSessionHold(guest, true)
  let queued:
    | (PromiseWithResolvers<void> & { url: string; options?: Electron.LoadURLOptions })
    | undefined
  const aborted = (): Error => Object.assign(new Error('ERR_ABORTED'), { errno: -3 })
  let stopped = false
  guest.stop = () => {
    stopped = true
    queued?.reject(aborted())
    queued = undefined
    held?.reject(aborted())
    held = undefined
    setBrowserGuestSessionHold(guest, false)
    stop.call(guest)
    // Chromium never started the request, so it won't report the stop to the reload control.
    guest.emit('did-stop-loading')
  }
  guest.loadURL = (url, options) => {
    held ??= holdGuestLoad(guest)
    queued?.reject(aborted())
    queued = { url, options, ...Promise.withResolvers<void>() }
    setBrowserGuestSessionHold(guest, true)
    return queued.promise
  }
  return (start, error) => {
    guest.stop = stop
    const request = queued
    guest.loadURL = loadURL
    if (start && stopped && discardStoppedAttach(guest)) {
      guestLoads.delete(guest)
      request?.resolve(guest.loadURL(request.url, request.options))
      held?.resolve(request?.promise)
      return
    }
    // Attach may request its own URL or only restore history. Both paths share the latest load.
    guest.loadURL = request ? () => request.promise : loadURL
    try {
      if (!start || !held || !startBrowserPageAttach(guest, request?.url)) {
        request?.reject(aborted())
        held?.reject(error ?? aborted())
        if (error && !guest.isDestroyed()) {
          const failed = guestLoads.get(guest)
          guest.once('did-navigate', () => {
            if (guestLoads.get(guest) === failed) {
              guestLoads.delete(guest)
            }
          })
        } else {
          guestLoads.delete(guest)
        }
        return
      }
      held.resolve(guestLoads.get(guest))
    } finally {
      guest.loadURL = loadURL
    }
    request?.resolve(guest.loadURL(request.url, request.options))
  }
}

/** Holds a webview's initial navigation until the guest attaches, `ready` settles, and optional profile extensions finish starting. */
function holdWebviewFirstLoadUntilReady(options: WebviewSessionInit, ready: Promise<void>): void {
  const { embedder, params, extensionProfileId, attachArgument: deferredPageAttach } = options
  // Suppress unhandled rejections if guest creation is cancelled before web-contents-created fires.
  void ready.catch(() => {})
  const assertProfileOwner = (): void => {
    const owner = browserSessionRegistry.profileIdForPartition(options.partition)
    if (!owner || owner !== extensionProfileId) {
      throw new Error('browser_profile_deleted')
    }
  }
  const afterReady = extensionProfileId
    ? async (guest: Electron.WebContents): Promise<void> => {
        await browserSessionRegistry.attachExtensions(extensionProfileId)
        // Guests created while session init deferred attach missed web-contents-created observation.
        if (!guest.isDestroyed()) {
          observeBrowserExtensionGuestIfLoaded(guest)
        }
        if (isBrowserExtensionSupportEnabled()) {
          const { whenBrowserExtensionsStartFor } =
            await import('../../browser/extensions/profile-sessions/browser-extension-page-start')
          await whenBrowserExtensionsStartFor(extensionProfileId)
        }
      }
    : undefined
  const src = params.src
  if (src) {
    delete params.src
  }
  // Electron creates the guest synchronously right after will-attach-webview.
  const claim = (_event: Electron.Event, guest: Electron.WebContents): void => {
    if (guest.getType() !== 'webview' || guest.hostWebContents !== embedder) {
      return
    }
    app.off('web-contents-created', claim)
    const finishPageAttach = deferredPageAttach ? holdPageNavigation(guest) : undefined
    const cancelled = Promise.withResolvers<void>()
    let navigated = false
    const onNavigate = (): void => {
      navigated = true
      cancelled.resolve()
    }
    const current = (): boolean => !navigated && !guest.isDestroyed()
    if (src || deferredPageAttach) {
      guest.once('did-start-navigation', onNavigate)
    }
    guest.once('destroyed', cancelled.resolve)
    const release = (start: boolean, error?: unknown): void => {
      guest.off('destroyed', cancelled.resolve)
      guest.off('did-start-navigation', onNavigate)
      if (finishPageAttach) {
        finishPageAttach(start, error)
        setBrowserGuestSessionHold(guest, false)
      }
    }
    const attached = new Promise<void>((resolve) => {
      const onAttach = (
        _attachEvent: Electron.Event,
        attachedGuest: Electron.WebContents
      ): void => {
        if (attachedGuest === guest) {
          done()
        }
      }
      const done = (): void => {
        embedder.off('did-attach-webview', onAttach)
        guest.off('destroyed', done)
        resolve()
      }
      embedder.on('did-attach-webview', onAttach)
      guest.once('destroyed', done)
    })
    void attached
      .then(async () => {
        let initial: Promise<void> | undefined = ready
        let startExtensions = afterReady
        while (current()) {
          try {
            await (initial ?? browserSessionRegistry.ensureSessionInitialized(options.partition))
            assertProfileOwner()
            if (current() && startExtensions) {
              await startExtensions(guest)
              assertProfileOwner()
              startExtensions = undefined
            }
            const clearing = browserSessionRegistry.pendingCookieClear(options.partition)
            if (!clearing) {
              break
            }
            await Promise.race([clearing, cancelled.promise])
          } catch (error) {
            if (error instanceof CookieClearInProgress) {
              await Promise.race([error.cleared, cancelled.promise])
            } else if (error instanceof CookieRestoreTimeout) {
              await Promise.race([error.restore, cancelled.promise])
            } else {
              throw error
            }
          }
          initial = undefined
        }
        const start = current()
        release(start)
        if (!start) {
          if (deferredPageAttach) {
            discardPendingBrowserPageAttach(guest)
          }
          return
        }
        if (!deferredPageAttach && src) {
          await guest.loadURL(src).catch(() => {})
        }
      })
      .catch((error: unknown) => {
        release(false, error)
        console.warn(
          '[browser-session] Aborting held first load after deferred session init failure:',
          error
        )
        const pageId = deferredPageAttach ? discardPendingBrowserPageAttach(guest) : null
        const page = pageId && pages.get(pageId)
        if (pageId && page && !embedder.isDestroyed() && current()) {
          restoreHistoryOnNextLoad(pageId, page, guest)
          embedder.send('browser:attach-failed', {
            browserPageId: pageId,
            attachToken: deferredPageAttach,
            webContentsId: guest.id,
            reason: browserPageAttachFailureReason(error)
          })
        }
      })
  }
  app.on('web-contents-created', claim)
  queueMicrotask(() => app.off('web-contents-created', claim))
}
