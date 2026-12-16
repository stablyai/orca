import { app } from 'electron'
import {
  holdWebviewFirstLoadForExtensionsIfLoaded,
  observeBrowserExtensionGuestIfLoaded
} from '../../browser/extensions/browser-extension-runtime-hooks'
import { isBrowserExtensionSupportEnabled } from '../../browser/extensions/browser-extension-support'
import {
  discardPendingBrowserPageAttach,
  cancelAdmittedBrowserPageAttach,
  startBrowserPageAttach
} from '../../browser/guest-lifecycle/browser-page-attach'
import { isBrowserRoutePartition } from '../../browser/routing/partitions/browser-route-identity'
import {
  isBrowserRoutePartitionCookiesReady,
  whenBrowserRoutePartitionCookiesReady
} from '../../browser/cookies/session-restore/browser-session-cookie-route-restore'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'

const heldDeferredAttachGuests = new WeakSet<Electron.WebContents>()

export function gateWebviewAttachForSessionInit(args: {
  embedder: Electron.WebContents
  params: Record<string, string>
  partition: string
  attachArgument: string | null
  extensionProfileId: string | null
  isProfilePartition: boolean
  isRoutePartition: boolean
  isLocalSshPartition: boolean
}): boolean {
  const resolved = resolveWebviewSessionReady(args)
  if (resolved.blocked) {
    const blockedPageId = args.attachArgument
      ? cancelAdmittedBrowserPageAttach(args.attachArgument)
      : null
    if (blockedPageId && !args.embedder.isDestroyed()) {
      args.embedder.send('browser:attach-failed', {
        browserPageId: blockedPageId,
        attachToken: args.attachArgument,
        reason: 'browser_session_init_blocked'
      })
    }
    return false
  }
  if (resolved.ready) {
    holdWebviewFirstLoadUntilReady(
      args.embedder,
      args.params,
      resolved.ready,
      args.extensionProfileId,
      { attachToken: args.attachArgument }
    )
  } else if (args.extensionProfileId) {
    void browserSessionRegistry.attachExtensions(args.extensionProfileId)
    holdWebviewFirstLoadForExtensionsIfLoaded(args.embedder, args.extensionProfileId, args.params)
  }
  return true
}

/** Materializes deferred profile policies or returns pending cookie-restore readiness for profile and route partitions. */
export function resolveWebviewSessionReady(args: {
  partition: string
  isProfilePartition: boolean
  isRoutePartition: boolean
  isLocalSshPartition: boolean
}): { blocked: true } | { blocked: false; ready: Promise<void> | null } {
  const { partition, isProfilePartition, isRoutePartition, isLocalSshPartition } = args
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
  if (
    (isRoutePartition || isLocalSshPartition) &&
    isBrowserRoutePartition(partition) &&
    !isBrowserRoutePartitionCookiesReady(partition)
  ) {
    return { blocked: false, ready: whenBrowserRoutePartitionCookiesReady(partition) }
  }
  return { blocked: false, ready: null }
}

/** True while a marker-attached guest is waiting on deferred session init before starting its first load. */
export function isWebviewFirstLoadHeldForSessionInit(guest: Electron.WebContents): boolean {
  return heldDeferredAttachGuests.has(guest)
}

/** Holds a webview's initial navigation until the guest attaches, `ready` settles, and optional profile extensions finish starting. */
export function holdWebviewFirstLoadUntilReady(
  embedder: Electron.WebContents,
  params: Record<string, string>,
  ready: Promise<void>,
  extensionProfileId?: string | null,
  options?: { attachToken?: string | null }
): void {
  // Suppress unhandled rejections if guest creation is cancelled before web-contents-created fires.
  void ready.catch(() => {})
  const deferredPageAttach = Boolean(options?.attachToken)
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
    if (deferredPageAttach) {
      heldDeferredAttachGuests.add(guest)
    }
    let navigated = false
    const onNavigate = (): void => {
      navigated = true
    }
    if (src || deferredPageAttach) {
      guest.once('did-start-navigation', onNavigate)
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
    // Abort held navigation and extension startup on init failure (e.g., deleted profile, cookie restore timeout, or proxy failure).
    void attached
      .then(() => ready)
      .then(async () => {
        if (!guest.isDestroyed()) {
          await afterReady?.(guest)
        }
        heldDeferredAttachGuests.delete(guest)
        if (src || deferredPageAttach) {
          guest.off('did-start-navigation', onNavigate)
        }
        if (navigated || guest.isDestroyed()) {
          if (deferredPageAttach) {
            discardPendingBrowserPageAttach(guest)
          }
          return
        }
        if (deferredPageAttach) {
          startBrowserPageAttach(guest)
        } else if (src) {
          await guest.loadURL(src).catch(() => {})
        }
      })
      .catch((error: unknown) => {
        heldDeferredAttachGuests.delete(guest)
        console.warn(
          '[browser-session] Aborting held first load after deferred session init failure:',
          error
        )
        if (src || deferredPageAttach) {
          guest.off('did-start-navigation', onNavigate)
        }
        const pageId = deferredPageAttach ? discardPendingBrowserPageAttach(guest) : null
        const reason = error instanceof Error && error.message ? error.message : String(error)
        if (pageId && !embedder.isDestroyed() && !guest.isDestroyed() && !navigated) {
          embedder.send('browser:attach-failed', {
            browserPageId: pageId,
            attachToken: options?.attachToken,
            webContentsId: guest.id,
            reason
          })
        }
      })
  }
  app.on('web-contents-created', claim)
  queueMicrotask(() => app.off('web-contents-created', claim))
}
