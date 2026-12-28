import { supersededGrabMode } from './browser-grab-mode-admission'
import {
  setBrowserGrabMode,
  cancelBrowserGrabMode,
  captureCleanBrowserPage,
  isCurrentBrowserGrabRequest,
  disposeGrabModeStateForPage,
  resetGrabModeState
} from '../../browser/element-grab/browser-grab-mode-sequencer'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { waitForNextTabRegistration } from '../../browser/guest-lifecycle/browser-tab-registration-wait'
import { isBrowserDomNavDirection } from '../../../shared/browser/element-grab/browser-dom-navigation'
import type {
  BrowserSetGrabModeArgs,
  BrowserSetGrabModeResult,
  BrowserAwaitGrabSelectionArgs,
  BrowserGrabResult,
  BrowserCancelGrabArgs,
  BrowserSetGrabLabelAvoidAreaArgs,
  BrowserGrabPickedElementPresentArgs,
  BrowserCaptureSelectionScreenshotArgs,
  BrowserCaptureSelectionScreenshotResult,
  BrowserExtractHoverArgs,
  BrowserExtractHoverResult,
  BrowserNavigateGrabArgs,
  BrowserNavigateGrabResult
} from '../../../shared/browser/element-grab/browser-grab-types'
import {
  GRAB_BUDGET,
  parseGrabLabelAvoidArea
} from '../../../shared/browser/element-grab/browser-grab-types'
import type {
  BrowserCaptureCleanPageArgs,
  BrowserCleanPageCapture
} from '../../../shared/browser/element-grab/browser-grab-clean-capture'

const GRAB_REGISTRATION_WAIT_MS = 1_000
// The doc-preview grant-revocation subscription lives in lazy-browser-grab-and-dictation-ipc:
// runtime grab commands populate the shared grab state before this module ever loads.
export { disposeGrabModeStateForPage, resetGrabModeState }

export function registerBrowserGrabHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  if (ipc === ipcMain) {
    for (const channel of [
      'browser:setGrabMode',
      'browser:awaitGrabSelection',
      'browser:cancelGrab',
      'browser:setGrabLabelAvoidArea',
      'browser:grabPickedElementPresent',
      'browser:captureSelectionScreenshot',
      'browser:extractHoverPayload',
      'browser:navigateGrabSelection',
      'browser:captureCleanPage'
    ]) {
      ipcMain.removeHandler(channel)
    }
  }

  ipc.handle(
    'browser:setGrabMode',
    async (event, args: BrowserSetGrabModeArgs): Promise<BrowserSetGrabModeResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return { ok: false, reason: 'not-authorized' }
      }
      if (
        typeof args?.browserPageId !== 'string' ||
        args.browserPageId.length > 256 ||
        typeof args.enabled !== 'boolean' ||
        (args.paletteKeys !== undefined && typeof args.paletteKeys !== 'boolean') ||
        (args.requestId !== undefined &&
          (typeof args.requestId !== 'string' || args.requestId.length > 200))
      ) {
        return supersededGrabMode()
      }
      return setBrowserGrabMode(
        args.browserPageId,
        args.enabled,
        () => browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id),
        (signal) =>
          waitForNextTabRegistration(args.browserPageId, GRAB_REGISTRATION_WAIT_MS, signal),
        {
          requestId: args.requestId,
          paletteKeys: args.paletteKeys,
          owner: `renderer:${event.sender.id}`,
          destination: event.sender,
          onPolicyRetired: () => {
            if (!event.sender.isDestroyed()) {
              event.sender.send('browser:grabPolicyRetired', {
                browserPageId: args.browserPageId,
                requestId: args.requestId
              })
            }
          }
        }
      )
    }
  )

  ipc.handle(
    'browser:captureCleanPage',
    async (event, args: BrowserCaptureCleanPageArgs): Promise<BrowserCleanPageCapture | null> => {
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        typeof args?.browserPageId !== 'string' ||
        args.browserPageId.length > 256 ||
        typeof args.requestId !== 'string' ||
        args.requestId.length > 200
      ) {
        return null
      }
      return captureCleanBrowserPage(
        args.browserPageId,
        () => browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id),
        { requestId: args.requestId, owner: `renderer:${event.sender.id}` }
      )
    }
  )

  ipc.handle(
    'browser:awaitGrabSelection',
    async (event, args: BrowserAwaitGrabSelectionArgs): Promise<BrowserGrabResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return { opId: args.opId, kind: 'error', reason: 'Not authorized' }
      }
      const guest = browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id)
      if (!guest) {
        return { opId: args.opId, kind: 'error', reason: 'Guest not ready' }
      }
      if (
        !isCurrentBrowserGrabRequest(
          args.browserPageId,
          guest,
          args.requestId,
          `renderer:${event.sender.id}`
        )
      ) {
        return { opId: args.opId, kind: 'cancelled', reason: 'navigation' }
      }
      return browserManager.grab.awaitGrabSelection(args.browserPageId, args.opId, guest)
    }
  )

  ipc.handle(
    'browser:setGrabLabelAvoidArea',
    async (event, args: BrowserSetGrabLabelAvoidAreaArgs): Promise<boolean> => {
      if (!isTrustedBrowserRenderer(event.sender) || typeof args?.browserPageId !== 'string') {
        return false
      }
      const area = parseGrabLabelAvoidArea(args.area)
      if (area === undefined) {
        return false
      }
      return browserManager.grab.setGrabLabelAvoidArea(args.browserPageId, area, event.sender.id)
    }
  )

  ipc.handle(
    'browser:grabPickedElementPresent',
    async (event, args: BrowserGrabPickedElementPresentArgs): Promise<boolean | null> => {
      if (
        !isTrustedBrowserRenderer(event.sender) ||
        typeof args?.browserPageId !== 'string' ||
        typeof args.selectionId !== 'string' ||
        args.selectionId.length === 0 ||
        args.selectionId.length > GRAB_BUDGET.selectorMaxLength
      ) {
        return false
      }
      const guest = browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id)
      return guest
        ? browserManager.grab.isGrabPickedElementPresent(
            args.selectionId,
            guest,
            args.interactive === true
          )
        : null
    }
  )

  ipc.handle('browser:cancelGrab', (event, args: BrowserCancelGrabArgs): boolean => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return false
    }
    return cancelBrowserGrabMode(
      args.browserPageId,
      () => browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id),
      args.requestId,
      `renderer:${event.sender.id}`
    )
  })

  ipc.handle(
    'browser:captureSelectionScreenshot',
    async (
      event,
      args: BrowserCaptureSelectionScreenshotArgs
    ): Promise<BrowserCaptureSelectionScreenshotResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return { ok: false, reason: 'Not authorized' }
      }
      // Only the picked element is captured; a rectangle alone could name any region of the page.
      if (typeof args.selectionId !== 'string' || args.selectionId.length === 0) {
        return { ok: false, reason: 'No picked element' }
      }
      const guest = browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id)
      if (!guest) {
        return { ok: false, reason: 'Guest not ready' }
      }
      const screenshot = await browserManager.grab.captureSelectionScreenshot(
        args.browserPageId,
        args.rect,
        args.selectionId,
        guest
      )
      if (!screenshot) {
        return { ok: false, reason: 'Screenshot capture failed' }
      }
      return { ok: true, screenshot }
    }
  )

  ipc.handle(
    'browser:extractHoverPayload',
    async (event, args: BrowserExtractHoverArgs): Promise<BrowserExtractHoverResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return { ok: false, reason: 'Not authorized' }
      }
      const guest = browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id)
      if (!guest) {
        return { ok: false, reason: 'Guest not ready' }
      }
      const payload = await browserManager.grab.extractHoverPayload(args.browserPageId, guest)
      if (!payload) {
        return { ok: false, reason: 'No element hovered' }
      }
      return { ok: true, payload }
    }
  )

  ipc.handle(
    'browser:navigateGrabSelection',
    async (event, args: BrowserNavigateGrabArgs): Promise<BrowserNavigateGrabResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        return { ok: false, reason: 'Not authorized' }
      }
      if (typeof args?.browserPageId !== 'string' || !isBrowserDomNavDirection(args.direction)) {
        return { ok: false, reason: 'Invalid navigation direction' }
      }
      const guest = browserManager.getAuthorizedGuest(args.browserPageId, event.sender.id)
      if (!guest) {
        return { ok: false, reason: 'Guest not ready' }
      }
      const payload = await browserManager.grab.navigateGrabSelection(
        args.browserPageId,
        args.direction,
        guest
      )
      if (!payload) {
        return { ok: false, reason: 'No element to navigate' }
      }
      return { ok: true, payload }
    }
  )
}
