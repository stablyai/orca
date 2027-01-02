import { isTrustedBrowserRenderer } from '../../../ipc/browser/browser-renderer-trust'
import { resolveRendererWebContents } from '../browser-guest-renderer-target'
import {
  setupGuestContextMenu,
  type BuildExtensionPageContextMenu
} from '../input/browser-guest-context-menu'
import { setupCopyLinkShortcutForwarding } from '../input/shortcuts/browser-guest-copy-link-shortcut'
import { setupGrabShortcutForwarding } from '../input/shortcuts/browser-guest-grab-shortcuts'
import { setupGuestMouseWheelZoomForwarding } from '../input/browser-guest-wheel-zoom'
import { setupGuestShortcutForwarding } from '../input/shortcuts/browser-guest-shortcut-forwarding'
import { setupGuestTargetUrlForwarding } from '../input/browser-guest-target-url'
import {
  canHistorySwipeNavigate,
  routeHistorySwipe,
  trackHistorySwipe
} from '../input/history-swipe-tracking'
import { isAgentInjectingInput } from '../../cdp/input/agent-input-injection'
import type { BrowserManagerSettings } from './browser-manager-settings'

type BrowserPageInputListenersHost = {
  readonly rendererIdByPageId: ReadonlyMap<string, number>
  readonly worktreeIdByPageId: ReadonlyMap<string, string>
  readonly workspaceIdByPageId: ReadonlyMap<string, string>
  settings: () => BrowserManagerSettings | undefined
  buildExtensionMenu: BuildExtensionPageContextMenu
  floatingWorkspaceShortcutsActive: () => boolean
  shouldForwardDictationShortcut: () => boolean
  rendererForPage: (browserPageId: string) => Electron.WebContents | null
  authorizedGuest: (
    browserPageId: string,
    rendererWebContentsId: number
  ) => Electron.WebContents | null
  hasActiveGrabOp: (browserPageId: string) => boolean
  isViewportPresetActive: (browserPageId: string, guestWebContentsId: number) => boolean
  canViewportScroll: (browserPageId: string, mouse: Electron.MouseWheelInputEvent) => boolean
  recordViewportScrollDelta: (browserPageId: string, deltaX: number, deltaY: number) => void
}

/** The context menu, shortcut, wheel and link-hover listeners on each page's current guest. */
export class BrowserPageInputListeners {
  private readonly contextMenuCleanupByTabId = new Map<string, () => void>()
  private readonly grabShortcutCleanupByTabId = new Map<string, () => void>()
  private readonly copyLinkShortcutCleanupByTabId = new Map<string, () => void>()
  private readonly shortcutForwardingCleanupByTabId = new Map<string, () => void>()
  private readonly mouseWheelZoomCleanupByTabId = new Map<string, () => void>()
  private readonly targetUrlCleanupByTabId = new Map<string, () => void>()

  constructor(private readonly host: BrowserPageInputListenersHost) {}

  attach(browserTabId: string, guest: Electron.WebContents): void {
    this.setupContextMenu(browserTabId, guest)
    this.setupGrabShortcut(browserTabId, guest)
    this.setupCopyLinkShortcut(browserTabId, guest)
    this.setupShortcutForwarding(browserTabId, guest)
    this.setupMouseWheelZoomForwarding(browserTabId, guest)
    this.setupTargetUrlForwarding(browserTabId, guest)
  }

  detachContextMenu(browserTabId: string): void {
    const cleanup = this.contextMenuCleanupByTabId.get(browserTabId)
    if (cleanup) {
      cleanup()
      this.contextMenuCleanupByTabId.delete(browserTabId)
    }
  }

  detachShortcutForwarding(browserTabId: string): void {
    const cleanup = this.shortcutForwardingCleanupByTabId.get(browserTabId)
    if (cleanup) {
      this.shortcutForwardingCleanupByTabId.delete(browserTabId)
      cleanup()
    }
  }

  /** Disposers for the listeners attached now; one a replacement guest attaches later is left alone. */
  currentDisposers(browserTabId: string): (() => void)[] {
    return [
      this.contextMenuCleanupByTabId,
      this.grabShortcutCleanupByTabId,
      this.copyLinkShortcutCleanupByTabId,
      this.shortcutForwardingCleanupByTabId,
      this.mouseWheelZoomCleanupByTabId,
      this.targetUrlCleanupByTabId
    ].map((owners) => {
      const dispose = owners.get(browserTabId)
      return () => {
        if (owners.get(browserTabId) === dispose) {
          owners.delete(browserTabId)
        }
        dispose?.()
      }
    })
  }

  forgetPointerListeners(): void {
    this.mouseWheelZoomCleanupByTabId.clear()
    this.targetUrlCleanupByTabId.clear()
  }

  private setupContextMenu(browserTabId: string, guest: Electron.WebContents): void {
    this.contextMenuCleanupByTabId.set(
      browserTabId,
      setupGuestContextMenu({
        browserTabId,
        guest,
        resolveRenderer: (tabId) => this.host.rendererForPage(tabId),
        buildExtensionMenu: (contents, params) => this.host.buildExtensionMenu(contents, params)
      })
    )
  }

  private setupGrabShortcut(browserTabId: string, guest: Electron.WebContents): void {
    const previousCleanup = this.grabShortcutCleanupByTabId.get(browserTabId)
    if (previousCleanup) {
      previousCleanup()
      this.grabShortcutCleanupByTabId.delete(browserTabId)
    }

    this.grabShortcutCleanupByTabId.set(
      browserTabId,
      setupGrabShortcutForwarding({
        browserTabId,
        guest,
        resolveRenderer: (tabId) => resolveRendererWebContents(this.host.rendererIdByPageId, tabId),
        hasActiveGrabOp: (tabId) => this.host.hasActiveGrabOp(tabId),
        getKeybindings: () => this.host.settings()?.keybindings,
        isCurrentGuest: () =>
          this.host.authorizedGuest(
            browserTabId,
            this.host.rendererIdByPageId.get(browserTabId) ?? -1
          ) === guest
      })
    )
  }

  private setupCopyLinkShortcut(browserTabId: string, guest: Electron.WebContents): void {
    const previousCleanup = this.copyLinkShortcutCleanupByTabId.get(browserTabId)
    if (previousCleanup) {
      previousCleanup()
      this.copyLinkShortcutCleanupByTabId.delete(browserTabId)
    }

    this.copyLinkShortcutCleanupByTabId.set(
      browserTabId,
      setupCopyLinkShortcutForwarding({
        browserTabId,
        guest,
        resolveRenderer: (tabId) => resolveRendererWebContents(this.host.rendererIdByPageId, tabId),
        getKeybindings: () => this.host.settings()?.keybindings
      })
    )
  }

  private setupShortcutForwarding(browserTabId: string, guest: Electron.WebContents): void {
    const previousCleanup = this.shortcutForwardingCleanupByTabId.get(browserTabId)
    if (previousCleanup) {
      previousCleanup()
      this.shortcutForwardingCleanupByTabId.delete(browserTabId)
    }

    const resolveRenderer = (tabId: string): Electron.WebContents | null =>
      resolveRendererWebContents(this.host.rendererIdByPageId, tabId)
    const cleanupShortcuts = setupGuestShortcutForwarding({
      browserTabId,
      guest,
      resolveRenderer,
      isLocalRenderer: isTrustedBrowserRenderer,
      shouldForwardDictationShortcut: () => this.host.shouldForwardDictationShortcut(),
      isMobileEmulatorEnabled: () => this.host.settings()?.mobileEmulatorEnabled !== false,
      getKeybindings: () => this.host.settings()?.keybindings,
      getFloatingWorkspaceShortcutsActive: () => this.host.floatingWorkspaceShortcutsActive(),
      resolveWorktreeId: (tabId) => this.host.worktreeIdByPageId.get(tabId) ?? null,
      resolveWorkspaceId: (tabId) => this.host.workspaceIdByPageId.get(tabId) ?? null
    })
    const cleanupHistorySwipe = trackHistorySwipe({
      contents: guest,
      isSuppressed: () =>
        isAgentInjectingInput(guest) || this.host.isViewportPresetActive(browserTabId, guest.id),
      canNavigate: (direction) =>
        canHistorySwipeNavigate(resolveRenderer(browserTabId), direction, {
          guest,
          browserPageId: browserTabId
        }),
      onUpdate: (update) =>
        routeHistorySwipe(resolveRenderer(browserTabId), update, {
          guest,
          browserPageId: browserTabId
        })
    })
    this.shortcutForwardingCleanupByTabId.set(browserTabId, () => {
      cleanupShortcuts()
      cleanupHistorySwipe()
    })
  }

  private setupMouseWheelZoomForwarding(browserTabId: string, guest: Electron.WebContents): void {
    const previousCleanup = this.mouseWheelZoomCleanupByTabId.get(browserTabId)
    if (previousCleanup) {
      previousCleanup()
      this.mouseWheelZoomCleanupByTabId.delete(browserTabId)
    }

    this.mouseWheelZoomCleanupByTabId.set(
      browserTabId,
      setupGuestMouseWheelZoomForwarding({
        browserTabId,
        guest,
        resolveRenderer: (tabId) => resolveRendererWebContents(this.host.rendererIdByPageId, tabId),
        isViewportPresetActive: () => this.host.isViewportPresetActive(browserTabId, guest.id),
        canViewportScroll: (mouse) => this.host.canViewportScroll(browserTabId, mouse),
        onViewportWheelConsumed: (deltaX, deltaY) =>
          this.host.recordViewportScrollDelta(browserTabId, deltaX, deltaY)
      })
    )
  }

  private setupTargetUrlForwarding(browserTabId: string, guest: Electron.WebContents): void {
    this.targetUrlCleanupByTabId.get(browserTabId)?.()
    this.targetUrlCleanupByTabId.set(
      browserTabId,
      setupGuestTargetUrlForwarding({
        browserTabId,
        guest,
        resolveRenderer: (tabId) => this.host.rendererForPage(tabId)
      })
    )
  }
}
