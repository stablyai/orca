import { app } from 'electron'
import { observeBrowserExtensionGuestIfLoaded } from '../../browser/extensions/browser-extension-runtime-hooks'
import { isBrowserExtensionSupportEnabled } from '../../browser/extensions/browser-extension-support'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'

/** Holds a direct webview's initial src until the guest attaches, `ready` settles, and optional profile extensions finish starting. */
export function holdWebviewFirstLoadUntilReady(
  embedder: Electron.WebContents,
  params: Record<string, string>,
  ready: Promise<void>,
  extensionProfileId?: string | null
): void {
  // Suppress unhandled rejections if guest creation is cancelled before web-contents-created fires.
  void ready.catch(() => {})
  const afterReady = extensionProfileId
    ? async (guest: Electron.WebContents): Promise<void> => {
        browserSessionRegistry.attachExtensions(extensionProfileId)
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
    app.off('web-contents-created', claim)
    let navigated = false
    const onNavigate = (): void => {
      navigated = true
    }
    if (src) {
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
    // Abort held navigation on fatal init failure (e.g., deleted profile or timed-out proxy).
    void Promise.all([attached, ready])
      .then(async () => {
        if (!guest.isDestroyed()) {
          await afterReady?.(guest)
        }
        if (src) {
          guest.off('did-start-navigation', onNavigate)
          if (!navigated && !guest.isDestroyed()) {
            await guest.loadURL(src).catch(() => {})
          }
        }
      })
      .catch((error: unknown) => {
        console.warn(
          '[browser-session] Aborting held first load after deferred session init failure:',
          error
        )
        if (src) {
          guest.off('did-start-navigation', onNavigate)
        }
      })
  }
  app.on('web-contents-created', claim)
  queueMicrotask(() => app.off('web-contents-created', claim))
}
