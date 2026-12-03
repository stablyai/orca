import { ipcMain, webContents, type IpcMainInvokeEvent } from 'electron'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import { isBrowserPageZoomDirection } from '../../../shared/browser/site-settings/browser-page-zoom'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { BrowserViewportOverride } from '../../../shared/browser/workspaces/browser-workspace-types'
import { isValidBrowserGrabRect } from '../../../shared/browser/annotations/browser-annotation-viewport-report'
import {
  isBrowserSiteColorScheme,
  type BrowserPageSiteDisplay
} from '../../../shared/browser/site-settings/browser-site-display'
import {
  isValidBrowserAnnotationViewportBridgeMarkers,
  isValidBrowserAnnotationViewportBridgeToken,
  type BrowserSetAnnotationViewportBridgeArgs
} from '../../../shared/browser/annotations/browser-annotation-viewport-bridge'

function isPagePoint(value: unknown): value is { x: number; y: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'x' in value &&
    'y' in value &&
    Number.isFinite(value.x) &&
    Number.isFinite(value.y)
  )
}

// Page/session operations exclude document previews.
const pageGuestId = (event: IpcMainInvokeEvent, browserPageId: unknown): number | null =>
  isTrustedBrowserRenderer(event.sender) && typeof browserPageId === 'string'
    ? browserManager.getGuestWebContentsId(browserPageId)
    : null

export function pageGuest(
  event: IpcMainInvokeEvent,
  browserPageId: unknown
): Electron.WebContents | null {
  const guestId = pageGuestId(event, browserPageId)
  const guest = guestId === null ? undefined : webContents.fromId(guestId)
  return guest && !guest.isDestroyed() ? guest : null
}

export function registerBrowserGuestViewHandlers(): void {
  ipcMain.removeHandler('browser:openDevTools')
  ipcMain.removeHandler('browser:closeDevTools')
  ipcMain.removeHandler('browser:setDevToolsDockBounds')
  ipcMain.removeHandler('browser:addWordToDictionary')
  ipcMain.removeHandler('browser:copyImageAt')
  ipcMain.removeHandler('browser:setViewportOverride')
  ipcMain.removeAllListeners?.('browser:reportViewportScrollState')
  ipcMain.removeHandler('browser:setAnnotationViewportBridge')
  ipcMain.removeHandler('browser:acceptDownload')
  ipcMain.removeHandler('browser:cancelDownload')
  ipcMain.removeHandler('browser:publishClientPageMetadata')
  ipcMain.removeHandler('browser:getPageSiteDisplay')
  ipcMain.removeHandler('browser:zoomPage')
  ipcMain.removeHandler('browser:setPageSiteColorScheme')
  ipcMain.removeHandler('browser:setPageAudioMuted')

  ipcMain.handle(
    'browser:getPageSiteDisplay',
    async (event, args: { browserPageId: string }): Promise<BrowserPageSiteDisplay | null> => {
      const guestId = pageGuestId(event, args?.browserPageId)
      if (guestId === null) {
        return null
      }
      const { browserSiteDisplayController } =
        await import('../../browser/site-settings/display/browser-site-display-controller')
      return browserSiteDisplayController.getPageDisplay(guestId)
    }
  )

  ipcMain.handle(
    'browser:zoomPage',
    async (
      event,
      args: { browserPageId: string; direction: unknown }
    ): Promise<BrowserPageSiteDisplay | null> => {
      const guestId = pageGuestId(event, args?.browserPageId)
      const { direction } = args
      if (guestId === null || !isBrowserPageZoomDirection(direction)) {
        return null
      }
      const { browserSiteDisplayController } =
        await import('../../browser/site-settings/display/browser-site-display-controller')
      return browserSiteDisplayController.zoomPage(guestId, direction)
    }
  )

  ipcMain.handle(
    'browser:setPageSiteColorScheme',
    async (
      event,
      args: { browserPageId: string; colorScheme: unknown }
    ): Promise<BrowserPageSiteDisplay | null> => {
      const guestId = pageGuestId(event, args?.browserPageId)
      const { colorScheme } = args
      if (guestId === null || (colorScheme !== null && !isBrowserSiteColorScheme(colorScheme))) {
        return null
      }
      const { browserSiteDisplayController } =
        await import('../../browser/site-settings/display/browser-site-display-controller')
      return browserSiteDisplayController.setColorScheme(guestId, colorScheme)
    }
  )

  ipcMain.handle(
    'browser:setPageAudioMuted',
    (
      event,
      args: { browserPageId: string; muted: unknown; browserTabId?: unknown; worktreeId?: unknown }
    ): boolean => {
      if (typeof args?.muted !== 'boolean') {
        return false
      }
      const guest = pageGuest(event, args.browserPageId)
      guest?.setAudioMuted(args.muted)
      // The tab's mute holds while its pages are freed; main-written rows read it from here.
      if (!isTrustedBrowserRenderer(event.sender) || typeof args.browserPageId !== 'string') {
        return false
      }
      // Older windows name only the page: its live registration names the tab and workspace.
      const tabId =
        typeof args.browserTabId === 'string'
          ? args.browserTabId
          : (browserManager.getWorkspaceIdForPage(args.browserPageId) ?? args.browserPageId)
      const worktreeId =
        typeof args.worktreeId === 'string'
          ? args.worktreeId
          : (browserManager.getWorktreeIdForTab(args.browserPageId) ?? null)
      if (typeof args.browserTabId !== 'string' && !guest) {
        return false
      }
      browserManager.windowPageRows.setTabMuted(tabId, args.muted, worktreeId)
      return true
    }
  )

  ipcMain.handle(
    'browser:openDevTools',
    (event, args: { browserPageId: string; inspectAt?: unknown; detach?: unknown }) => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return false
      }
      return browserManager.openDevTools(
        args.browserPageId,
        isPagePoint(args.inspectAt) ? args.inspectAt : undefined,
        { detach: args.detach === true }
      )
    }
  )

  ipcMain.handle('browser:closeDevTools', (event, args: { browserPageId: unknown }): void => {
    if (isTrustedBrowserRenderer(event.sender) && typeof args?.browserPageId === 'string') {
      browserManager.closeDevTools(args.browserPageId)
    }
  })

  ipcMain.handle(
    'browser:setDevToolsDockBounds',
    (
      event,
      args: { browserPageId: unknown; bounds: unknown; snapshot?: unknown }
    ): Promise<string | null> | null => {
      if (!isTrustedBrowserRenderer(event.sender) || typeof args?.browserPageId !== 'string') {
        return null
      }
      return browserManager.setDevToolsDockBounds(
        args.browserPageId,
        isValidBrowserGrabRect(args.bounds) ? args.bounds : null,
        args.snapshot === true
      )
    }
  )

  ipcMain.handle(
    'browser:addWordToDictionary',
    (event, args: { browserPageId: string; word: unknown }): boolean => {
      const guest = pageGuest(event, args?.browserPageId)
      if (!guest || typeof args.word !== 'string' || !args.word) {
        return false
      }
      return guest.session.addWordToSpellCheckerDictionary(args.word)
    }
  )

  ipcMain.handle(
    'browser:copyImageAt',
    (event, args: { browserPageId: string; point: unknown }): boolean => {
      const guest = pageGuest(event, args?.browserPageId)
      if (!guest || !isPagePoint(args.point)) {
        return false
      }
      guest.copyImageAt(args.point.x, args.point.y)
      return true
    }
  )

  ipcMain.handle(
    'browser:setViewportOverride',
    (
      event,
      args: {
        browserPageId: string
        override: BrowserViewportOverride | null
      }
    ) => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return false
      }
      // Reject non-finite or negative renderer metrics before they can wedge CDP emulation.
      if (args.override !== null) {
        const { width, height, deviceScaleFactor, mobile } = args.override
        const isFinitePositive = (n: unknown): n is number =>
          typeof n === 'number' && Number.isFinite(n) && n > 0
        if (!isFinitePositive(width) || width < 1 || width > 10000) {
          return false
        }
        if (!isFinitePositive(height) || height < 1 || height > 10000) {
          return false
        }
        if (
          !isFinitePositive(deviceScaleFactor) ||
          deviceScaleFactor < 0.1 ||
          deviceScaleFactor > 5
        ) {
          return false
        }
        if (typeof mobile !== 'boolean') {
          return false
        }
      }
      return browserManager.setViewportOverride(args.browserPageId, args.override)
    }
  )

  ipcMain.on?.(
    'browser:reportViewportScrollState',
    (
      event,
      args: {
        browserPageId?: unknown
        state?: {
          scrollLeft?: unknown
          scrollTop?: unknown
          maxScrollLeft?: unknown
          maxScrollTop?: unknown
        }
      }
    ) => {
      if (!isTrustedBrowserRenderer(event.sender) || typeof args?.browserPageId !== 'string') {
        return
      }
      const state = args.state
      if (!state) {
        return
      }
      browserManager.setViewportScrollState(args.browserPageId, event.sender.id, {
        scrollLeft: Number(state.scrollLeft),
        scrollTop: Number(state.scrollTop),
        maxScrollLeft: Number(state.maxScrollLeft),
        maxScrollTop: Number(state.maxScrollTop)
      })
    }
  )

  ipcMain.handle(
    'browser:setAnnotationViewportBridge',
    (event, args: BrowserSetAnnotationViewportBridgeArgs): Promise<boolean> | boolean => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return false
      }
      if (
        typeof args?.browserPageId !== 'string' ||
        typeof args.enabled !== 'boolean' ||
        typeof args.emitViewport !== 'boolean' ||
        !isValidBrowserAnnotationViewportBridgeMarkers(args.markers) ||
        (args.selectionId !== undefined &&
          (typeof args.selectionId !== 'string' || args.selectionId.length > 80)) ||
        !isValidBrowserAnnotationViewportBridgeToken(args.token)
      ) {
        return false
      }
      // Tools may target documents too; authority resolution binds either guest to its owning renderer.
      const resolveGuest = (): Electron.WebContents | null =>
        browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id)
      if (!resolveGuest()) {
        return false
      }
      // Queued operations must resolve the current guest when they run.
      return browserManager.setAnnotationViewportBridge(
        args.browserPageId,
        {
          enabled: args.enabled,
          emitViewport: args.emitViewport,
          markers: args.markers,
          selectionId: args.selectionId,
          token: args.token
        },
        resolveGuest
      )
    }
  )

  registerLazyIpcHandleGroup(['browser:publishClientPageMetadata'], async (ipc) => {
    const { registerBrowserClientPageMetadataHandler } =
      await import('./browser-client-page-metadata-ipc')
    registerBrowserClientPageMetadataHandler(ipc)
  })

  ipcMain.handle('browser:cancelDownload', (event, args: { downloadId: string }) => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return false
    }
    return browserManager.cancelDownload({
      downloadId: args.downloadId,
      senderWebContentsId: event.sender.id
    })
  })
}
