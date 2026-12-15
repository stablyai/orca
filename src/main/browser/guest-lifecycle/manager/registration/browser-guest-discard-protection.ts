import {
  installBrowserGuestIdleProtection,
  readBrowserGuestIdleProtection
} from './browser-guest-idle-protection'
export {
  setBrowserGuestSemanticVisibility,
  registerBrowserSessionNotificationGrant
} from './browser-guest-idle-protection'
import { randomUUID } from 'node:crypto'
import {
  type BrowserPageStateFormData,
  readBrowserGuestCurrentFormData
} from './browser-page-state-form-data'
import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  BROWSER_GUEST_PROTECTION_REPORT,
  type BrowserGuestDiscardProtection
} from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  createSubframeProtectionController,
  readSubframesDiscardProtection,
  type SubframeProtection
} from './browser-guest-subframe-discard-protection'

type ProtectionOwner = {
  generation: string | null
  dirty: boolean | null
  navigating: boolean
  currentEdited: boolean
  currentPost: boolean
  currentPostChecked: boolean
  mediaGranted: boolean
  unavailable: boolean
  // Null until the private observer reports them for the current challenge.
  pictureInPicture: boolean | null
  pdf: boolean | null
  subframes: WeakMap<Electron.WebFrameMain, SubframeProtection>
  changed: () => void
}
const owners = new WeakMap<Electron.WebContents, ProtectionOwner>()
export function invalidateBrowserGuestDiscardProtection(guest: Electron.WebContents): void {
  try {
    owners.get(guest)?.changed()
  } catch {
    // A disposed recipient must not fail a debugger acquisition.
  }
}

export function readBrowserGuestDiscardProtection(
  guest: Electron.WebContents
): BrowserGuestDiscardProtection {
  const result = (
    protection: BrowserGuestDiscardProtection['protection'],
    reason: BrowserGuestDiscardProtection['reason']
  ): BrowserGuestDiscardProtection => ({ webContentsId: guest.id, protection, reason })
  if (guest.isDestroyed() || guest.isCrashed()) {
    return result('gone', 'gone')
  }
  const owner = owners.get(guest)
  if (!owner || owner.unavailable || owner.navigating || owner.dirty === null) {
    return result('unknown', 'observer')
  }
  if (owner.dirty) {
    return result('protected', 'edits')
  }
  // Restore reloads a POST entry as a plain GET, so reopening a POST result would show another page.
  if (owner.currentPost) {
    return result('protected', 'post')
  }
  if (owner.pictureInPicture === null || owner.pdf === null) {
    return result('unknown', 'observer')
  }
  if (owner.pictureInPicture) {
    return result('protected', 'picture-in-picture')
  }
  if (owner.pdf) {
    return result('protected', 'pdf')
  }
  const subframeResult = readSubframesDiscardProtection(guest, owner.subframes)
  if (subframeResult) {
    return result(subframeResult.protection, subframeResult.reason)
  }
  if (guest.isCurrentlyAudible()) {
    return result('protected', 'audio')
  }
  if (owner.mediaGranted) {
    return result('protected', 'capture')
  }
  try {
    // Only web and data pages can be freed; files and workspace documents stay.
    if (!/^(https?|data):/i.test(guest.getURL())) {
      return result('protected', 'url')
    }
  } catch {
    return result('unknown', 'observer')
  }
  return result('discardable', 'clean')
}

export function readBrowserGuestDiscardAdmission(
  guest: Electron.WebContents,
  proactive: boolean
): BrowserGuestDiscardProtection {
  return readBrowserGuestIdleProtection(guest, readBrowserGuestDiscardProtection(guest), proactive)
}

export function installBrowserGuestDiscardProtection(
  guest: Electron.WebContents,
  changed: () => void
): () => void {
  const owner: ProtectionOwner = {
    changed,
    generation: null,
    dirty: null,
    unavailable: false,
    navigating: false,
    currentEdited: false,
    currentPost: false,
    currentPostChecked: false,
    mediaGranted: false,
    pictureInPicture: null,
    pdf: null,
    subframes: new WeakMap()
  }
  owners.set(guest, owner)
  let published: BrowserGuestDiscardProtection | undefined
  const publish = (invalidateDocument = false): void => {
    const next = readBrowserGuestDiscardProtection(guest)
    if (
      !invalidateDocument &&
      published?.protection === next.protection &&
      published.reason === next.reason
    ) {
      return
    }
    published = next
    changed()
  }
  const subframes = createSubframeProtectionController({
    guest,
    isGuestBlocked: () => owner.navigating || owner.unavailable,
    getSubframes: () => owner.subframes,
    markFallbackPost: () => {
      owner.currentPost = true
    },
    publish
  })
  const invalidate = (): void => {
    owner.generation = owner.dirty = owner.pictureInPicture = owner.pdf = null
    // Preserve per-document subframe edit/POST latches across transient unresponsiveness or cancelled navigations.
    subframes.invalidateChallenges()
    publish(true)
  }
  const snapshot = (): void => {
    if (guest.isDestroyed() || guest.isCrashed() || owner.navigating || owner.unavailable) {
      return
    }
    owner.generation = randomUUID()
    owner.dirty = owner.pictureInPicture = owner.pdf = null
    publish(true)
    try {
      guest.mainFrame.send(BROWSER_GUEST_PROTECTION_CHALLENGE, owner.generation)
    } catch {
      // Missing observers stay protected until a real readiness event rebinds them.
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
    owner.currentEdited ||= payload.dirty
    owner.dirty = owner.currentEdited || payload.dirty
    // An observer that omits a field cannot prove its document safe.
    owner.pictureInPicture =
      'pictureInPicture' in payload && typeof payload.pictureInPicture === 'boolean'
        ? payload.pictureInPicture
        : null
    owner.pdf =
      'contentType' in payload && typeof payload.contentType === 'string'
        ? payload.contentType === 'application/pdf'
        : null
    publish()
  }
  // Only the current document protects; restored back/forward entries reload on demand.
  const navigation = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      owner.navigating = true
      invalidate()
    } else if (details.isMainFrame && !owner.currentPostChecked && !owner.currentEdited) {
      // History API updates drop the entry's form body while the POST result stays on screen, so
      // read it once per document before the first one lands; edits already protect until commit.
      owner.currentPostChecked = true
      owner.currentPost ||= readBrowserGuestCurrentFormData(guest) !== 'none'
      publish()
    } else if (!details.isMainFrame) {
      subframes.handleChildNavigation(details.isSameDocument, details.frame)
    }
  }
  const committed = (): void => {
    owner.currentEdited = false
    // Set when a discard finds Chromium recorded a form body; read only then, not on every load.
    owner.currentPost = false
    owner.currentPostChecked = false
    owner.mediaGranted = false
    owner.subframes = new WeakMap()
    subframes.reset()
    publish()
  }
  const settled = (): void => {
    owner.navigating = false
    owner.unavailable = false
    snapshot()
    subframes.snapshotSubframes('missing')
  }
  const loadStopped = (): void => {
    const needsSnapshot = owner.navigating || owner.generation === null
    owner.navigating = false
    if (needsSnapshot) {
      snapshot()
      subframes.snapshotSubframes('rechallenge')
    } else {
      publish()
      subframes.snapshotSubframes('missing')
    }
  }
  const unresponsive = (): void => {
    owner.unavailable = true
    invalidate()
  }
  const responsive = (): void => {
    owner.unavailable = false
    snapshot()
    subframes.snapshotSubframes('reset')
  }
  const inPageNavigation = (_event: Electron.Event, _url: string, isMainFrame: boolean): void => {
    if (isMainFrame) {
      publish()
    }
  }
  const stopIdleProtection = installBrowserGuestIdleProtection(guest, publish)
  guest.on('ipc-message', report)
  guest.on('dom-ready', settled)
  guest.on('did-stop-loading', loadStopped)
  guest.on('responsive', responsive)
  guest.on('unresponsive', unresponsive)
  guest.on('render-process-gone', unresponsive)
  guest.on('did-start-navigation', navigation)
  guest.on('did-navigate', committed)
  guest.on('did-navigate-in-page', inPageNavigation)
  return () => {
    subframes.dispose()
    stopIdleProtection()
    if (owners.get(guest) === owner) {
      owners.delete(guest)
    }
    guest.off('ipc-message', report)
    guest.off('dom-ready', settled)
    guest.off('did-stop-loading', loadStopped)
    guest.off('responsive', responsive)
    guest.off('unresponsive', unresponsive)
    guest.off('render-process-gone', unresponsive)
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

/** A discard read the current page's form data; a POST result is kept from further attempts. */
export function noteBrowserGuestFormData(
  guest: Electron.WebContents,
  formData: BrowserPageStateFormData
): void {
  const owner = owners.get(guest)
  if (owner && formData === 'form-data') {
    owner.currentPost = true
  }
}
