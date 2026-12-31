import type { BrowserGuestDiscardProtection } from '#shared/browser/guest-lifecycle/browser-guest-discard-protection'

type IdleProtection = {
  audibleChangedAt: number | null
  audioExpiry?: ReturnType<typeof setTimeout>
  backgroundActivityAt: number | null
  backgroundActivityExpiry?: ReturnType<typeof setTimeout>
}
const idleProtection = new WeakMap<Electron.WebContents, IdleProtection>()
// Orca's page visibility, not the native window's: a page shown in a minimized window stays visible.
type HiddenEpisode = { retriedRefresh: boolean }
const semanticVisibility = new WeakMap<Electron.WebContents, true | HiddenEpisode>()
const notificationGrants = new WeakMap<Electron.Session, (pageUrl: string) => boolean>()
const RECENT_AUDIO_MS = 60_000
const RECENT_BACKGROUND_ACTIVITY_MS = 15 * 60_000

const semanticVisibilityListeners = new Set<(guest: Electron.WebContents) => void>()

export function setBrowserGuestSemanticVisibility(
  guest: Electron.WebContents,
  visible: boolean | null
): void {
  if (visible === null) {
    semanticVisibility.delete(guest)
  } else if (visible) {
    semanticVisibility.set(guest, true)
  } else if (!readBrowserGuestHiddenEpisode(guest)) {
    semanticVisibility.set(guest, { retriedRefresh: false })
  }
  for (const listener of semanticVisibilityListeners) {
    listener(guest)
  }
}

export function onBrowserGuestSemanticVisibilityChanged(
  listener: (guest: Electron.WebContents) => void
): () => void {
  semanticVisibilityListeners.add(listener)
  return () => semanticVisibilityListeners.delete(listener)
}

/** Null until the owning renderer has reported this page's visibility. */
export function readBrowserGuestSemanticVisibility(guest: Electron.WebContents): boolean | null {
  const state = semanticVisibility.get(guest)
  return state === undefined ? null : state === true
}

export function readBrowserGuestHiddenEpisode(
  guest: Electron.WebContents
): HiddenEpisode | undefined {
  const state = semanticVisibility.get(guest)
  return state === true ? undefined : state
}

/** The partition's existing permission answers; read without prompting. */
export function registerBrowserSessionNotificationGrant(
  sess: Electron.Session,
  isGranted: (pageUrl: string) => boolean
): void {
  notificationGrants.set(sess, isGranted)
}

/** A pending rearm needs a wakeup when the audio grace period ends. */
export function hasRecentBrowserGuestAudio(
  guest: Electron.WebContents,
  onExpiry?: () => void
): boolean {
  const owner = idleProtection.get(guest)
  if (!owner || owner.audibleChangedAt === null) {
    return false
  }
  const remaining = owner.audibleChangedAt + RECENT_AUDIO_MS - performance.now()
  if (remaining <= 0) {
    return false
  }
  if (onExpiry && !owner.audioExpiry) {
    owner.audioExpiry = setTimeout(() => {
      owner.audioExpiry = undefined
      if (!guest.isDestroyed() && idleProtection.get(guest) === owner) {
        onExpiry()
      }
    }, Math.ceil(remaining))
    owner.audioExpiry.unref?.()
  }
  return true
}

/** Checks live-only state at admission; proactive adds idle-only protections. */
export function readBrowserGuestIdleProtection(
  guest: Electron.WebContents,
  protection: BrowserGuestDiscardProtection,
  proactive: boolean
): BrowserGuestDiscardProtection {
  const owner = idleProtection.get(guest)
  if (protection.protection !== 'discardable' || !owner) {
    return protection
  }
  const result = (
    reason: BrowserGuestDiscardProtection['reason']
  ): BrowserGuestDiscardProtection => ({ ...protection, protection: 'protected', reason })
  let url: string
  try {
    url = guest.getURL()
    if (guest.isBeingCaptured()) {
      return result('capture')
    }
  } catch {
    return { ...protection, protection: 'unknown', reason: 'observer' }
  }
  if (hasRecentBrowserGuestAudio(guest)) {
    return result('audio')
  }
  if (!proactive) {
    return protection
  }
  if (
    owner.backgroundActivityAt !== null &&
    performance.now() - owner.backgroundActivityAt < RECENT_BACKGROUND_ACTIVITY_MS
  ) {
    return result('background-activity')
  }
  // Partitions without Orca's permission handler deny notifications.
  if (notificationGrants.get(guest.session)?.(url)) {
    return result('notifications')
  }
  return protection
}

export function installBrowserGuestIdleProtection(
  guest: Electron.WebContents,
  changed: () => void
): () => void {
  const owner: IdleProtection = { audibleChangedAt: null, backgroundActivityAt: null }
  idleProtection.set(guest, owner)
  const audioChanged = (): void => {
    clearTimeout(owner.audioExpiry)
    owner.audioExpiry = undefined
    owner.audibleChangedAt = performance.now()
    changed()
  }
  // Protect actively updating background titles for a rolling 15-minute window instead of latching permanently
  // for the document's lifetime; ignore favicon-only swaps (e.g. dark-mode media queries).
  let title: string | null = null
  const titleUpdated = (_event: Electron.Event, next: string): void => {
    const titleChanged = title !== null && next !== title
    title = next
    if (titleChanged && readBrowserGuestSemanticVisibility(guest) === false && !guest.isLoading()) {
      owner.backgroundActivityAt = performance.now()
      clearTimeout(owner.backgroundActivityExpiry)
      owner.backgroundActivityExpiry = setTimeout(() => {
        owner.backgroundActivityExpiry = undefined
        if (!guest.isDestroyed() && idleProtection.get(guest) === owner) {
          changed()
        }
      }, RECENT_BACKGROUND_ACTIVITY_MS)
      owner.backgroundActivityExpiry.unref?.()
    }
  }
  // Keep the baseline: unchanged titles aren't re-sent after a commit.
  const committed = (): void => {
    clearTimeout(owner.backgroundActivityExpiry)
    owner.backgroundActivityExpiry = undefined
    owner.backgroundActivityAt = null
  }
  guest.on('audio-state-changed', audioChanged)
  guest.on('page-title-updated', titleUpdated)
  guest.on('did-navigate', committed)
  return () => {
    clearTimeout(owner.audioExpiry)
    clearTimeout(owner.backgroundActivityExpiry)
    idleProtection.delete(guest)
    guest.off('audio-state-changed', audioChanged)
    guest.off('page-title-updated', titleUpdated)
    guest.off('did-navigate', committed)
  }
}
