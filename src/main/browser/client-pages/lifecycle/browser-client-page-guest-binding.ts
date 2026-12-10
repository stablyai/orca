import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { BrowserRoutePageGuestIdentity } from '../../routing/guest-authority/browser-route-page-authority'
import { resolveTabRegistrationWaiters } from '../../../ipc/browser/browser-tab-registration-wait'
import { announceRegisteredBrowserExtensionTab } from '../../extensions/tabs-and-windows/browser-extension-tab-lifecycle'

export type BrowserClientPageGuestBindingInput = {
  registration: BrowserRoutePageGuestIdentity
  browserProfileId: string
}

/** Register pages before automation so downloads and popups can resolve their owner. */
export type BrowserClientPageGuestBinding = {
  bindReplacement?(input: BrowserClientPageGuestBindingInput): void
  bind(input: BrowserClientPageGuestBindingInput): void
  /** 'guest-destroyed' keeps the page's downloads running, as when Memory Saver frees it. */
  release(
    registration: BrowserRoutePageGuestIdentity,
    reason?: 'page-closed' | 'guest-destroyed'
  ): void
}

type BrowserClientPageGuestBindingHooks = {
  onRegistered?: (browserPageId: string, webContentsId: number) => void
}

function defaultOnRegistered(browserPageId: string, webContentsId: number): void {
  resolveTabRegistrationWaiters(browserPageId)
  announceRegisteredBrowserExtensionTab(browserPageId, webContentsId)
}

export function createBrowserClientPageGuestBinding(
  browserManager: Pick<
    BrowserManager,
    'getGuestWebContentsId' | 'registerGuest' | 'unregisterGuest'
  >,
  hooks?: BrowserClientPageGuestBindingHooks
): BrowserClientPageGuestBinding {
  const onRegistered = hooks?.onRegistered ?? defaultOnRegistered
  return {
    bindReplacement: ({ registration, browserProfileId }) => {
      const bound = browserManager.registerGuest(
        {
          browserPageId: registration.browserPageId,
          sessionProfileId: browserProfileId,
          webContentsId: registration.webContentsId,
          rendererWebContentsId: registration.rendererWebContentsId
        },
        { retainPreviousGuestPolicies: true }
      )
      if (
        !bound ||
        browserManager.getGuestWebContentsId(registration.browserPageId) !==
          registration.webContentsId
      ) {
        throw new Error('browser_client_page_guest_registration_failed')
      }
      onRegistered(registration.browserPageId, registration.webContentsId)
    },
    bind: ({ registration, browserProfileId }) => {
      if (
        browserManager.getGuestWebContentsId(registration.browserPageId) ===
        registration.webContentsId
      ) {
        return
      }
      const bound = browserManager.registerGuest({
        browserPageId: registration.browserPageId,
        sessionProfileId: browserProfileId,
        webContentsId: registration.webContentsId,
        rendererWebContentsId: registration.rendererWebContentsId
      })
      if (!bound) {
        // Download refusal preserves isolation, so a binding failure need not fail page creation.
        console.warn(
          '[browser-client-page] Guest binding refused; downloads on this page cannot report progress.'
        )
        return
      }
      onRegistered(registration.browserPageId, registration.webContentsId)
    },
    release: (registration, reason) => {
      // Retirement may already have removed or replaced this binding.
      if (
        browserManager.getGuestWebContentsId(registration.browserPageId) !==
        registration.webContentsId
      ) {
        return
      }
      browserManager.unregisterGuest(registration.browserPageId, reason)
    }
  }
}
