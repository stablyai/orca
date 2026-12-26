import {
  installBrowserGuestIdleProtection,
  readBrowserGuestIdleProtection
} from './browser-guest-idle-protection'
export {
  setBrowserGuestSemanticVisibility,
  registerBrowserSessionNotificationGrant
} from './browser-guest-idle-protection'
import { randomUUID } from 'node:crypto'
import type { BrowserPageStateFormData } from './browser-page-state-form-data'
import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  BROWSER_GUEST_PROTECTION_REPORT,
  type BrowserGuestDiscardProtection as Protection
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  createGuestFormDataTracker,
  createGuestProtectionRefresher,
  evaluateGuestDiscardProtection,
  type ProtectionOwner
} from './browser-guest-post-latch'
import {
  createSubframeProtectionController,
  readChildFrames
} from './browser-guest-subframe-discard-protection'

const owners = new WeakMap<Electron.WebContents, ProtectionOwner>()
export function invalidateBrowserGuestDiscardProtection(guest: Electron.WebContents): void {
  try {
    owners.get(guest)?.changed()
  } catch {
    // A disposed recipient must not fail a debugger acquisition.
  }
}

export function readBrowserGuestDiscardProtection(guest: Electron.WebContents): Protection {
  return evaluateGuestDiscardProtection(guest, owners.get(guest))
}

export function readBrowserGuestDiscardAdmission(
  guest: Electron.WebContents,
  proactive: boolean
): Protection {
  return readBrowserGuestIdleProtection(guest, readBrowserGuestDiscardProtection(guest), proactive)
}

export function noteBrowserGuestIdleDiscard(guest: Electron.WebContents, state?: Protection): void {
  owners.get(guest)?.refresher.noteIdleDiscard(state)
}

/** Sends a fresh challenge to every live frame before discard and vetoes missing or protected replies. */
export function refreshBrowserGuestDiscardProtection(
  guest: Electron.WebContents,
  signal?: AbortSignal,
  timeoutMs?: number
): Promise<boolean> {
  return owners.get(guest)?.refresher.refresh(signal, timeoutMs) ?? Promise.resolve(false)
}

export function installBrowserGuestDiscardProtection(
  guest: Electron.WebContents,
  changed: (rearmIdle?: boolean) => void,
  kind: 'browser' | 'document' = 'browser'
): () => void {
  const formData = createGuestFormDataTracker(guest)
  const refresher = createGuestProtectionRefresher({
    guest,
    changed,
    documentPreview: kind === 'document',
    readProtection: () => readBrowserGuestDiscardProtection(guest),
    challengeAllFrames: (): boolean => {
      const children = readChildFrames(guest)
      return children !== null && snapshot() && subframes.challengeAllForRefresh(children)
    }
  })
  const owner: ProtectionOwner = {
    changed,
    generation: null,
    dirty: null,
    unavailable: false,
    navigating: false,
    currentEdited: false,
    currentPost: false,
    pendingSameDocPostCount: null,
    mediaGranted: false,
    pictureInPicture: null,
    pdf: null,
    subframes: new WeakMap(),
    resetProvenZeroPost: formData.reset,
    refresher
  }
  owners.set(guest, owner)
  const { publish } = refresher
  const subframes = createSubframeProtectionController({
    guest,
    isGuestBlocked: () => owner.navigating || owner.unavailable,
    getSubframes: () => owner.subframes,
    formData,
    markFallbackPost: () => {
      owner.currentPost = true
    },
    onChallenge: refresher.challenge,
    onSubframeReport: refresher.report,
    resumeAfterNavigation: () => !owner.navigating && refresher.resumeAfterNavigation(),
    onMainFrameLoadFailed: () => {
      if (owner.navigating && !guest.isLoading()) {
        loadStopped()
      }
    },
    publish
  })
  const invalidate = (state: 'navigating' | 'unavailable'): void => {
    owner[state] = true
    owner.generation = owner.dirty = owner.pictureInPicture = owner.pdf = null
    // Preserve per-document subframe edit/POST latches across transient unresponsiveness or cancelled navigations.
    subframes.invalidateChallenges()
    publish(true)
  }
  const snapshot = (): boolean => {
    if (guest.isDestroyed() || guest.isCrashed() || owner.navigating || owner.unavailable) {
      return false
    }
    const generation = randomUUID()
    refresher.challenge(owner.generation, generation)
    owner.generation = generation
    owner.dirty = owner.pictureInPicture = owner.pdf = null
    publish(true)
    try {
      guest.mainFrame.send(BROWSER_GUEST_PROTECTION_CHALLENGE, owner.generation)
      return true
    } catch {
      // Missing observers stay protected until a real readiness event rebinds them.
      return false
    }
  }
  const report = (event: Electron.IpcMainEvent, channel: string, payload: unknown): void => {
    if (
      channel !== BROWSER_GUEST_PROTECTION_REPORT ||
      guest.isDestroyed() ||
      event.sender !== guest ||
      !payload ||
      typeof payload !== 'object'
    ) {
      return
    }
    if ('unloaded' in payload && payload.unloaded === true) {
      subframes.handleUnloadHint(event.senderFrame)
      return
    }
    if (!event.senderFrame) {
      return
    }
    if (event.senderFrame !== guest.mainFrame) {
      subframes.handleReport(event.senderFrame, payload)
      return
    }
    if ('ready' in payload && payload.ready === true) {
      snapshot()
      return
    }
    if (
      owner.navigating ||
      owner.unavailable ||
      !owner.generation ||
      !('generation' in payload) ||
      payload.generation !== owner.generation ||
      !('dirty' in payload) ||
      typeof payload.dirty !== 'boolean'
    ) {
      return
    }
    owner.dirty = owner.currentEdited = owner.currentEdited || payload.dirty
    // An observer that omits a field cannot prove its document safe.
    owner.pictureInPicture =
      'pictureInPicture' in payload && typeof payload.pictureInPicture === 'boolean'
        ? payload.pictureInPicture
        : null
    owner.pdf =
      'contentType' in payload && typeof payload.contentType === 'string'
        ? payload.contentType === 'application/pdf'
        : null
    if (!refresher.report(owner)) {
      publish()
    }
  }
  // Only the current document protects; restored back/forward entries reload on demand.
  const navigation = (details: Electron.WebContentsDidStartNavigationEventParams): void => {
    if (details.isSameDocument) {
      refresher.abortForSameDocumentNavigation()
    } else {
      refresher.interrupt('navigation')
    }
    if (!details.isMainFrame) {
      subframes.handleChildNavigation(details.isSameDocument, details.frame)
    } else if (!details.isSameDocument) {
      invalidate('navigating')
    } else if (
      !owner.currentPost &&
      owner.pendingSameDocPostCount === null &&
      !owner.currentEdited
    ) {
      // Compare POST body counts across same-document updates so a parent replaceState does not latch a child POST.
      const count = formData.readCount()
      if (count !== 0) {
        owner.pendingSameDocPostCount = count
        publish()
      }
    }
  }
  const committed = (): void => {
    owner.currentEdited = owner.currentPost = false
    owner.pendingSameDocPostCount = null
    formData.reset()
    owner.mediaGranted = false
    owner.subframes = new WeakMap()
    subframes.reset()
    refresher.reset()
    publish()
  }
  const settled = (): void => {
    owner.navigating = owner.unavailable = false
    snapshot()
    // Never clear a child frame's navigating flag on parent dom-ready; its own commit/finish/fail does that.
    subframes.snapshotSubframes('missing', false)
  }
  const loadStopped = (): void => {
    const needsSnapshot = owner.navigating || owner.generation === null
    owner.navigating = false
    if (refresher.resumeAfterNavigation(needsSnapshot)) {
      return
    }
    if (needsSnapshot) {
      snapshot()
    } else {
      publish()
    }
    subframes.snapshotSubframes(needsSnapshot ? 'rechallenge' : 'missing', !guest.isLoading())
  }
  const unresponsive = (): void => {
    refresher.interrupt('stall')
    invalidate('unavailable')
  }
  const crashed = (): void => {
    refresher.reset()
    invalidate('unavailable')
  }
  const responsive = (): void => {
    owner.unavailable = false
    snapshot()
    subframes.snapshotSubframes('reset', !guest.isLoading())
  }
  const inPageNavigation = (_event: Electron.Event, _url: string, isMainFrame: boolean): void => {
    refresher.abortForSameDocumentNavigation()
    if (!isMainFrame) {
      return
    }
    if (owner.pendingSameDocPostCount !== null) {
      const beforeCount = owner.pendingSameDocPostCount
      owner.pendingSameDocPostCount = null
      if (formData.didDropPostBody(beforeCount)) {
        owner.currentPost = true
      }
    }
    publish()
  }
  const stopIdleProtection = installBrowserGuestIdleProtection(guest, publish)
  guest.on('ipc-message', report)
  guest.on('dom-ready', settled)
  guest.on('did-stop-loading', loadStopped)
  guest.on('devtools-closed', publish)
  guest.on('responsive', responsive)
  guest.on('unresponsive', unresponsive)
  guest.on('render-process-gone', crashed)
  guest.on('did-start-navigation', navigation)
  guest.on('did-navigate', committed)
  guest.on('did-navigate-in-page', inPageNavigation)
  return () => {
    subframes.dispose()
    stopIdleProtection()
    if (owners.get(guest) === owner) {
      owners.delete(guest)
    }
    refresher.reset()
    guest.off('ipc-message', report)
    guest.off('dom-ready', settled)
    guest.off('did-stop-loading', loadStopped)
    guest.off('devtools-closed', publish)
    guest.off('responsive', responsive)
    guest.off('unresponsive', unresponsive)
    guest.off('render-process-gone', crashed)
    guest.off('did-start-navigation', navigation)
    guest.off('did-navigate', committed)
    guest.off('did-navigate-in-page', inPageNavigation)
  }
}

export function protectBrowserGuestMedia(guest: Electron.WebContents): void {
  const owner = owners.get(guest)
  if (owner) {
    owner.mediaGranted = true
  }
}

/** A discard read the current page's form data; latch permanently only when no child frames exist. */
export function noteBrowserGuestFormData(
  guest: Electron.WebContents,
  formData: BrowserPageStateFormData
): void {
  const owner = owners.get(guest)
  if (!owner || formData !== 'form-data') {
    return
  }
  owner.resetProvenZeroPost()
  if (readChildFrames(guest)?.length === 0) {
    owner.currentPost = true
  }
}
