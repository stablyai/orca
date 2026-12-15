import { ipcMain, webContents, type IpcMainInvokeEvent } from 'electron'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import { updateBrowserSplitFocusEligibility } from '../../browser/guest-lifecycle/input/shortcuts/browser-split-focus-eligibility'
import { recordWindowPageAudioMuted } from '../../browser/guest-lifecycle/manager/window-page-rows'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { registerBrowserSiteDisplayHandlers } from './browser-site-display-ipc'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { BrowserViewportOverride } from '../../../shared/browser/workspaces/browser-workspace-types'
import {
  isBrowserViewportDimension,
  isBrowserViewportScale
} from '../../../shared/browser/guest-lifecycle/browser-viewport-limits'
import { isValidBrowserGrabRect } from '../../../shared/browser/annotations/browser-annotation-viewport-report'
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
  ipcMain.removeAllListeners?.('browser:reportSplitFocusEligibility')
  ipcMain.removeHandler('browser:setAnnotationViewportBridge')
  ipcMain.removeHandler('browser:acceptDownload')
  ipcMain.removeHandler('browser:cancelDownload')
  ipcMain.removeHandler('browser:publishClientPageMetadata')
  ipcMain.removeHandler('browser:setPageAudioMuted')

  registerBrowserSiteDisplayHandlers(pageGuestId)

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
      return recordWindowPageAudioMuted(
        browserManager,
        { ...args, muted: args.muted },
        Boolean(guest)
      )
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
        reapplyOnLoad?: boolean
      }
    ) => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return false
      }
      // Reject non-finite or negative renderer metrics before they can wedge CDP emulation.
      if (args.override !== null) {
        const { width, height, deviceScaleFactor, mobile } = args.override
        if (
          !isBrowserViewportDimension(width) ||
          !isBrowserViewportDimension(height) ||
          !isBrowserViewportScale(deviceScaleFactor) ||
          typeof mobile !== 'boolean'
        ) {
          return false
        }
      }
      return browserManager.setViewportOverride(args.browserPageId, args.override, {
        source: args.reapplyOnLoad === true ? 'load' : 'user'
      })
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

  ipcMain.on?.(
    'browser:reportSplitFocusEligibility',
    (event, eligibilityByWorkspaceId: unknown) => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return
      }
      updateBrowserSplitFocusEligibility(event.sender, eligibilityByWorkspaceId)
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
