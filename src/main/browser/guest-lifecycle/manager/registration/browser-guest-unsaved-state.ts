import { readBrowserGuestCurrentFormData } from './browser-page-state-form-data'
import { readChildFrames } from './browser-guest-subframe-tree'
import {
  owners as discardProtectionOwners,
  noteBrowserGuestFormData
} from './browser-guest-discard-protection'

/** True only for real unsaved page state (main/subframe DOM edits or form POST), never media/PDF/loading. */
export function hasBrowserGuestUnsavedState(guest: Electron.WebContents): boolean {
  if (guest.isDestroyed() || guest.isCrashed()) {
    return false
  }
  const owner = discardProtectionOwners.get(guest)
  if (owner) {
    if (
      owner.currentEdited ||
      owner.dirty === true ||
      owner.currentPost ||
      owner.pendingSameDocPostCount !== null
    ) {
      return true
    }
    const children = readChildFrames(guest)
    if (children) {
      for (const frame of children) {
        const sub = owner.subframes.get(frame)
        if (
          sub &&
          (sub.edited || sub.dirty === true || sub.post || sub.pendingSameDocPostCount !== null)
        ) {
          return true
        }
      }
    }
  }
  const formData = readBrowserGuestCurrentFormData(guest)
  if (formData === 'form-data') {
    noteBrowserGuestFormData(guest, formData)
    return true
  }
  return false
}
