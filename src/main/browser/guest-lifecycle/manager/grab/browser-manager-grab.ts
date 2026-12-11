import {
  isAgentInjectingKeyboard,
  recoverBrowserInputGuard
} from '../../../cdp/input/agent-input-injection'
import type { GrabNativeKeySession } from '../../../element-grab/grab-native-key-session'
import { webContents } from 'electron'
import type { GrabDocumentScope } from '../../../element-grab/grab-guest-execution'
import type { BrowserCleanPageCapture } from '../../../../../shared/browser/element-grab/browser-grab-clean-capture'
import {
  getWorkspaceDocPageGuest,
  readDocPreviewGuestDocumentUrl
} from '../../../document-preview/doc-preview-guest-policy'
import type { BrowserDomNavDirection } from '../../../../../shared/browser/element-grab/browser-dom-navigation'
import type {
  BrowserGrabCancelReason,
  BrowserGrabResult,
  BrowserGrabRect,
  BrowserGrabPayload,
  BrowserGrabScreenshot,
  BrowserGrabLabelAvoidArea
} from '../../../../../shared/browser/element-grab/browser-grab-types'
import { BrowserManagerViewport } from '../viewport/browser-manager-viewport'
import type * as GrabRuntimeModule from './browser-manager-grab-runtime'

let grabRuntimePromise: Promise<typeof GrabRuntimeModule> | null = null
function loadGrabRuntime(): Promise<typeof GrabRuntimeModule> {
  grabRuntimePromise ??= import('./browser-manager-grab-runtime')
  return grabRuntimePromise
}

const LABEL_SYNC_ATTEMPTS = 4

type LabelSync = {
  guest: Electron.WebContents
  scope: GrabDocumentScope
  dirty: boolean
  done: Promise<boolean>
}

export abstract class BrowserManagerGrab extends BrowserManagerViewport {
  /** One advisory footprint delivery per page; a newer footprint joins it instead of racing it. */
  private readonly labelSyncByTabId = new Map<string, LabelSync>()
  /** The annotate palette's footprint per page, re-sent to each newly armed picker. */
  private readonly grabLabelAvoidAreaByTabId = new Map<
    string,
    { area: BrowserGrabLabelAvoidArea; rendererWebContentsId: number }
  >()
  /** Private preload key ownership for the current document and hosting renderer. */
  private readonly nativeKeysByTabId = new Map<string, GrabNativeKeySession>()
  async isGrabPickedElementPresent(
    selectionId: string,
    guest: Electron.WebContents,
    interactive = false
  ): Promise<boolean | null> {
    const { isPickedElementPresent } = await loadGrabRuntime()
    return isPickedElementPresent(guest, selectionId, interactive)
  }

  async setGrabLabelAvoidArea(
    browserTabId: string,
    area: BrowserGrabLabelAvoidArea | null,
    rendererWebContentsId: number
  ): Promise<boolean> {
    const guest = this.getAuthorizedGuest(browserTabId, rendererWebContentsId)
    const retained = this.grabLabelAvoidAreaByTabId.get(browserTabId)
    // Guest loss permits only its recorded owner to clear the retained footprint.
    if (!guest && (area !== null || retained?.rendererWebContentsId !== rendererWebContentsId)) {
      return false
    }
    if (area) {
      this.grabLabelAvoidAreaByTabId.set(browserTabId, { area, rendererWebContentsId })
    } else {
      this.grabLabelAvoidAreaByTabId.delete(browserTabId)
    }
    if (guest) {
      const runtime = await loadGrabRuntime()
      return this.syncLabelAvoidArea(browserTabId, guest, runtime.grabDocumentScope(guest), runtime)
    }
    return true
  }

  /** Busy execution delays the footprint instead of failing it; each attempt reads the newest one. */
  private syncLabelAvoidArea(
    browserTabId: string,
    guest: Electron.WebContents,
    scope: GrabDocumentScope,
    runtime: typeof GrabRuntimeModule
  ): Promise<boolean> {
    const running = this.labelSyncByTabId.get(browserTabId)
    if (running && running.guest === guest && running.scope === scope) {
      running.dirty = true
      return running.done
    }
    const sync: LabelSync = { guest, scope, dirty: true, done: Promise.resolve(false) }
    this.labelSyncByTabId.set(browserTabId, sync)
    const isCurrent = (): boolean => this.labelSyncByTabId.get(browserTabId) === sync
    sync.done = (async (): Promise<boolean> => {
      // Starts after the caller's synchronous turn so a footprint set in the same turn joins this attempt.
      await Promise.resolve()
      let applied = false
      for (let attempt = 0; sync.dirty && attempt < LABEL_SYNC_ATTEMPTS && isCurrent(); attempt++) {
        sync.dirty = false
        const area = this.grabLabelAvoidAreaByTabId.get(browserTabId)?.area ?? null
        applied = await runtime.sendGrabLabelAvoidArea(guest, area, scope)
        if (!applied && !guest.isDestroyed() && scope.current) {
          sync.dirty = true
          await runtime.whenGrabScriptLaneIdle(guest)
        }
      }
      if (isCurrent()) {
        this.labelSyncByTabId.delete(browserTabId)
      }
      return applied
    })()
    return sync.done
  }

  /** Authorize tools for browsing and document guests; documents stay outside browsing maps. */
  getAuthorizedGuest(
    browserTabId: string,
    senderWebContentsId: number
  ): Electron.WebContents | null {
    const docGuest = getWorkspaceDocPageGuest(browserTabId, senderWebContentsId)
    if (docGuest) {
      return docGuest
    }
    const registeredRenderer = this.rendererWebContentsIdByTabId.get(browserTabId)
    if (registeredRenderer == null || registeredRenderer !== senderWebContentsId) {
      return null
    }
    const guestId = this.webContentsIdByTabId.get(browserTabId)
    if (guestId == null) {
      return null
    }
    const guest = webContents.fromId(guestId)
    if (!guest || guest.isDestroyed()) {
      // Clear every per-tab entry when a guest is stale.
      this.unregisterGuest(browserTabId)
      return null
    }
    return guest
  }

  hasActiveGrabOp(browserTabId: string): boolean {
    return this.grabSessionController.hasActiveGrabOp(browserTabId)
  }

  async setGrabMode(
    browserTabId: string,
    enabled: boolean,
    guest: Electron.WebContents,
    host?: Electron.WebContents,
    canDeliver?: () => boolean,
    signal?: AbortSignal,
    onUnavailable?: () => void,
    paletteKeys = true
  ): Promise<boolean> {
    if (signal?.aborted || canDeliver?.() === false) {
      return false
    }
    const runtime = await loadGrabRuntime()
    if (signal?.aborted || canDeliver?.() === false) {
      return false
    }
    const scope = runtime.grabDocumentScope(guest)
    this.nativeKeysByTabId.get(browserTabId)?.stop()
    this.nativeKeysByTabId.delete(browserTabId)
    if (!enabled) {
      this.cancelGrabOp(browserTabId, 'user')
      runtime.retireGrabOverlay(scope)
      return (
        (await runtime.runGrabOverlayScript(guest, 'teardown', signal, scope)) === true &&
        scope.current &&
        canDeliver?.() !== false &&
        !signal?.aborted
      )
    }
    // Arm eagerly so hover feedback appears before selection starts.
    const armed = await runtime.runGrabOverlayScript(guest, 'arm', signal, scope)
    if (signal?.aborted || canDeliver?.() === false || !scope.current) {
      if (armed) {
        runtime.retireGrabOverlay(scope)
      }
      return false
    }
    // Advisory: a busy lane delays the footprint but never turns a completed arm into a failure.
    if (armed && this.grabLabelAvoidAreaByTabId.has(browserTabId)) {
      void this.syncLabelAvoidArea(browserTabId, guest, scope, runtime)
    }
    let keys: GrabNativeKeySession | null = null
    let keysReady = true
    if (armed && host) {
      const session = new runtime.GrabNativeKeySession(
        guest,
        host,
        browserTabId,
        () => {
          if (this.nativeKeysByTabId.get(browserTabId) === session) {
            this.nativeKeysByTabId.delete(browserTabId)
          }
        },
        canDeliver,
        onUnavailable,
        paletteKeys
      )
      keys = session
      this.nativeKeysByTabId.set(browserTabId, session)
      keysReady =
        (await recoverBrowserInputGuard(guest)) &&
        (await session.setEnabled(!isAgentInjectingKeyboard(guest)))
    }
    const delivered =
      armed === true && keysReady && scope.current && canDeliver?.() !== false && !signal?.aborted
    // A failed key handshake, or one superseded meanwhile (a successor cancelled before it ran never retires this
    // picker), must not leave the picker drawn or its keys live.
    if (armed && !delivered) {
      runtime.retireGrabOverlay(scope)
      keys?.stop()
      if (keys && this.nativeKeysByTabId.get(browserTabId) === keys) {
        this.nativeKeysByTabId.delete(browserTabId)
      }
    }
    return delivered
  }

  async awaitGrabSelection(
    browserTabId: string,
    opId: string,
    guest: Electron.WebContents
  ): Promise<BrowserGrabResult> {
    const keys = this.nativeKeysByTabId.get(browserTabId)
    const result = await this.grabSessionController.awaitGrabSelection(browserTabId, opId, guest)
    if (
      result.kind !== 'selected' &&
      result.kind !== 'context-selected' &&
      !this.grabSessionController.hasActiveGrabOp(browserTabId) &&
      this.nativeKeysByTabId.get(browserTabId) === keys
    ) {
      keys?.stop()
      this.nativeKeysByTabId.delete(browserTabId)
    }
    return result
  }

  /**
   * With `opId`, only that op is cancelled: a newer op or a re-armed picker's keys on the page are
   * left alone, and the op's own wait stops its keys only if a re-arm has not replaced them.
   */
  cancelGrabOp(browserTabId: string, reason: BrowserGrabCancelReason, opId?: string): void {
    if (opId === undefined) {
      this.nativeKeysByTabId.get(browserTabId)?.stop()
      this.nativeKeysByTabId.delete(browserTabId)
      if (reason === 'evicted' || reason === 'navigation') {
        this.grabLabelAvoidAreaByTabId.delete(browserTabId)
      }
    }
    this.grabSessionController.cancelGrabOp(browserTabId, reason, opId)
  }

  async captureSelectionScreenshot(
    _browserTabId: string,
    rect: BrowserGrabRect,
    selectionId: string | undefined,
    guest: Electron.WebContents
  ): Promise<BrowserGrabScreenshot | null> {
    const { captureGrabSelectionScreenshot } = await loadGrabRuntime()
    return captureGrabSelectionScreenshot(rect, guest, selectionId, () =>
      this.holdPaintForCapture(guest.id)
    )
  }

  async captureCleanPage(
    guest: Electron.WebContents,
    signal: AbortSignal
  ): Promise<BrowserCleanPageCapture | null> {
    const runtime = await loadGrabRuntime()
    // A readback waiting for the lane must not submit after the page moved on to another document.
    const scope = runtime.grabDocumentScope(guest)
    const sameDocument = (): boolean => scope.current && runtime.grabDocumentScope(guest) === scope
    const hold = (): (() => void) => this.holdPaintForCapture(guest.id)
    return runtime.captureCleanDocumentPage(guest, signal, hold, sameDocument)
  }

  private async readHoverOverlayPayload(
    guest: Electron.WebContents,
    overlayAction:
      | { action: 'extractHover' }
      | { action: 'navigateDom'; argument: BrowserDomNavDirection }
  ): Promise<BrowserGrabPayload | null> {
    try {
      const { requestGrabExecution, clampGrabPayload } = await loadGrabRuntime()
      const execution = await requestGrabExecution(guest, '', {
        capturePick: 'hover',
        overlayAction
      })
      if (!execution.ok || !execution.value || typeof execution.value !== 'object') {
        return null
      }
      return clampGrabPayload(execution.value, readDocPreviewGuestDocumentUrl(guest))
    } catch {
      return null
    }
  }

  /** Preserve the active selection overlay and awaitClick listener. */
  extractHoverPayload(
    _browserTabId: string,
    guest: Electron.WebContents
  ): Promise<BrowserGrabPayload | null> {
    return this.readHoverOverlayPayload(guest, { action: 'extractHover' })
  }

  /** Walks the highlighted or frozen grab target through the DOM hierarchy. */
  navigateGrabSelection(
    _browserTabId: string,
    direction: BrowserDomNavDirection,
    guest: Electron.WebContents
  ): Promise<BrowserGrabPayload | null> {
    return this.readHoverOverlayPayload(guest, { action: 'navigateDom', argument: direction })
  }
}
