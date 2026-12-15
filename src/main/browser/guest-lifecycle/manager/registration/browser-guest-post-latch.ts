import type { BrowserGuestDiscardProtection } from '../../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { readBrowserGuestCurrentFormDataCount } from './browser-page-state-form-data'
import {
  readSubframesDiscardProtection,
  type SubframeProtection
} from './browser-guest-subframe-tree'

export type ProtectionOwner = {
  generation: string | null
  dirty: boolean | null
  navigating: boolean
  currentEdited: boolean
  currentPost: boolean
  provenNonPost: boolean
  pendingSameDocPostCount: number | 'unknown' | null
  mediaGranted: boolean
  unavailable: boolean
  // Null until the private observer reports them for the current challenge.
  pictureInPicture: boolean | null
  pdf: boolean | null
  subframes: WeakMap<Electron.WebFrameMain, SubframeProtection>
  resetProvenZeroPost: () => void
  changed: () => void
}

export type GuestFormDataTracker = {
  readCount: () => number | 'unknown'
  reset: () => void
  didDropPostBody: (beforeCount: number | 'unknown') => boolean
}

/** Caches proven-zero POST presence until a navigation or frame creation can introduce a form body. */
export function createGuestFormDataTracker(guest: Electron.WebContents): GuestFormDataTracker {
  let provenZeroPost = false
  const readCount = (): number | 'unknown' => {
    if (provenZeroPost) {
      return 0
    }
    const count = readBrowserGuestCurrentFormDataCount(guest)
    if (count === 0) {
      provenZeroPost = true
    }
    return count
  }
  return {
    readCount,
    reset: () => {
      provenZeroPost = false
    },
    didDropPostBody: (beforeCount) => {
      const afterCount = readCount()
      return beforeCount === 'unknown' || afterCount === 'unknown' || afterCount < beforeCount
    }
  }
}

export function evaluateGuestDiscardProtection(
  guest: Electron.WebContents,
  owner: ProtectionOwner | undefined
): BrowserGuestDiscardProtection {
  const result = (
    protection: BrowserGuestDiscardProtection['protection'],
    reason: BrowserGuestDiscardProtection['reason']
  ): BrowserGuestDiscardProtection => ({ webContentsId: guest.id, protection, reason })
  if (guest.isDestroyed() || guest.isCrashed()) {
    return result('gone', 'gone')
  }
  if (!owner || owner.unavailable || owner.navigating || owner.dirty === null) {
    return result('unknown', 'observer')
  }
  if (owner.dirty) {
    return result('protected', 'edits')
  }
  // Restore reloads a POST entry as a plain GET, so reopening a POST result would show another page.
  if (owner.currentPost || owner.pendingSameDocPostCount !== null) {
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
