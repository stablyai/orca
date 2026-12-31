import type { BrowserHttpAuthPrompt } from '#shared/browser/prompts/browser-http-auth'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  answerBrowserPagePrompts,
  browserPagePromptOrigin,
  getBrowserPagePromptDetails
} from './browser-page-prompts'

type BrowserHttpAuthGuest = Pick<
  Electron.WebContents,
  'id' | 'getURL' | 'isDestroyed' | 'on' | 'removeListener' | 'once'
>

type ProgrammedGuestHttpAuth = {
  origin: string | null
  username: string
  password: string
}

const programmedCredentialsByGuestId = new Map<number, ProgrammedGuestHttpAuth>()
const programmedCleanupAttachedGuestIds = new Set<number>()
const pendingOriginLatchCleanupByGuestId = new Map<number, () => void>()

/** What the site asks for while its prompt is open, null otherwise. */
export function getBrowserHttpAuthPrompt(guestId: number): BrowserHttpAuthPrompt | null {
  const details = getBrowserPagePromptDetails(guestId, 'http-auth')
  return isPlainRecord(details) && typeof details.origin === 'string'
    ? { origin: details.origin, retry: details.retry === true }
    : null
}

/** Also answers the site if it is asking right now. */
export function setBrowserGuestHttpAuthCredentials(
  guest: BrowserHttpAuthGuest,
  username: string,
  password: string
): { ok: true; origin: string | null } {
  pendingOriginLatchCleanupByGuestId.get(guest.id)?.()
  pendingOriginLatchCleanupByGuestId.delete(guest.id)

  const asking = getBrowserHttpAuthPrompt(guest.id)
  const origin = asking?.origin ?? browserPagePromptOrigin(guest.getURL())
  const entry: ProgrammedGuestHttpAuth = { origin, username, password }
  programmedCredentialsByGuestId.set(guest.id, entry)

  // When set on an empty/about:blank tab, lock to the first requested top-level HTTP(S) origin
  // before redirects or later navigations can occur.
  if (origin === null) {
    const onNavigation = (
      _event: Electron.Event,
      url: string,
      isInPlace: boolean,
      isMainFrame: boolean
    ): void => {
      if (!isMainFrame || isInPlace) {
        return
      }
      const nextOrigin = browserPagePromptOrigin(url)
      if (!nextOrigin) {
        return
      }
      if (programmedCredentialsByGuestId.get(guest.id) === entry) {
        entry.origin = nextOrigin
      }
      guest.removeListener('did-start-navigation', onNavigation)
      pendingOriginLatchCleanupByGuestId.delete(guest.id)
    }
    guest.on('did-start-navigation', onNavigation)
    pendingOriginLatchCleanupByGuestId.set(guest.id, () => {
      guest.removeListener('did-start-navigation', onNavigation)
    })
  }

  if (!programmedCleanupAttachedGuestIds.has(guest.id)) {
    programmedCleanupAttachedGuestIds.add(guest.id)
    guest.once('destroyed', () => {
      clearBrowserGuestHttpAuthCredentials(guest.id)
    })
  }
  if (asking) {
    answerBrowserPagePrompts(guest.id, 'http-auth', { username, password })
  }
  return { ok: true, origin }
}

export function getBrowserGuestHttpAuthCredentials(
  guestWebContentsId: number
): ProgrammedGuestHttpAuth | undefined {
  return programmedCredentialsByGuestId.get(guestWebContentsId)
}

export function clearBrowserGuestHttpAuthCredentials(guestWebContentsId: number): void {
  pendingOriginLatchCleanupByGuestId.get(guestWebContentsId)?.()
  pendingOriginLatchCleanupByGuestId.delete(guestWebContentsId)
  programmedCredentialsByGuestId.delete(guestWebContentsId)
  programmedCleanupAttachedGuestIds.delete(guestWebContentsId)
}
