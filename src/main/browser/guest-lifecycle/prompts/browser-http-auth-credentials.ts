import type { BrowserManager } from '../manager/browser-manager'
import {
  answerBrowserHttpAuthPrompt,
  browserPagePromptOrigin,
  hasBrowserHttpAuthPrompt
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

/** The site whose open prompt holds up the tab's own navigation; null for prompts of frames and subresources. */
export function browserSignInOrigin(
  guest: Electron.WebContents,
  navigations: Pick<BrowserManager, 'awaitedOrigin'>
): string | null {
  const origin = navigations.awaitedOrigin(guest)
  return origin && hasBrowserHttpAuthPrompt(guest.id, origin) ? origin : null
}

/** `signInOrigin` comes from `browserSignInOrigin`; its open prompt is answered too. */
export function setBrowserGuestHttpAuthCredentials(
  guest: BrowserHttpAuthGuest,
  username: string,
  password: string,
  signInOrigin: string | null = null
): { ok: true; origin: string | null } {
  pendingOriginLatchCleanupByGuestId.get(guest.id)?.()
  pendingOriginLatchCleanupByGuestId.delete(guest.id)

  const origin = signInOrigin ?? browserPagePromptOrigin(guest.getURL())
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
  if (signInOrigin) {
    answerBrowserHttpAuthPrompt(guest.id, signInOrigin, { username, password })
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
