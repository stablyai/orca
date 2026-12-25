import { webContents } from 'electron'
import type { BrowserGuestLookup } from '../registration/browser-guest-directory'
import type { BrowserListedPages } from '../registration/browser-listed-pages'
import type { WindowPageRows } from '../window-page-rows'
import type { BrowserGuestStateNotices } from './browser-guest-state-notices'

/** Each page's sound: what plays, who muted it, and the mute a server page keeps across guests. */
export class BrowserPageAudio {
  // A viewer's mute outlives the page's guest, as a desktop tab re-mutes each new guest.
  private readonly mutedOffscreenPageIds = new Set<string>()

  constructor(
    private readonly guests: Pick<
      BrowserGuestLookup,
      | 'pageIdByGuestId'
      | 'offscreenGuestIds'
      | 'workspaceIdByPageId'
      | 'worktreeIdByPageId'
      | 'rendererForPage'
    >,
    private readonly listedPages: Pick<BrowserListedPages, 'listedPageGuestId'>,
    private readonly windowPageRows: Pick<WindowPageRows, 'setTabMuted'>,
    private readonly notices: Pick<BrowserGuestStateNotices, 'guestChanged'>
  ) {}

  isServerPageMuted(browserPageId: string): boolean {
    return this.mutedOffscreenPageIds.has(browserPageId)
  }

  forgetPage(browserPageId: string): void {
    this.mutedOffscreenPageIds.delete(browserPageId)
  }

  watch(guest: Electron.WebContents): () => void {
    const forwardAudioState = (
      event: Electron.Event<Electron.WebContentsAudioStateChangedEventParams>
    ): void => {
      const browserPageId = this.guests.pageIdByGuestId.get(guest.id)
      if (browserPageId) {
        this.notifyAudioStateChanged(browserPageId, event.audible)
      }
      // Server pages and their popups have no renderer; viewers read their sound from session rows.
      this.notices.guestChanged(guest.id)
    }
    guest.on('audio-state-changed', forwardAudioState)
    return () => {
      if (!guest.isDestroyed()) {
        guest.off('audio-state-changed', forwardAudioState)
      }
    }
  }

  /** A viewer's mute of a page this host runs; the window drawing it updates its tab, server pages republish. */
  setGuestAudioMuted(guest: Electron.WebContents, muted: boolean): void {
    guest.setAudioMuted(muted)
    const browserPageId = this.guests.pageIdByGuestId.get(guest.id)
    if (browserPageId && this.guests.offscreenGuestIds.has(guest.id)) {
      if (muted) {
        this.mutedOffscreenPageIds.add(browserPageId)
      } else {
        this.mutedOffscreenPageIds.delete(browserPageId)
      }
    }
    if (browserPageId && !this.guests.offscreenGuestIds.has(guest.id)) {
      // The window's tab strip takes it from the message below; main-written rows from here.
      this.windowPageRows.setTabMuted(
        this.guests.workspaceIdByPageId.get(browserPageId) ?? browserPageId,
        muted,
        this.guests.worktreeIdByPageId.get(browserPageId)
      )
    }
    if (browserPageId) {
      this.guests.rendererForPage(browserPageId)?.send('browser:audio-muted-changed', {
        browserPageId,
        muted
      })
    }
    this.notices.guestChanged(guest.id)
  }

  notifyAudioStateChanged(browserPageId: string, audible: boolean): void {
    this.guests.rendererForPage(browserPageId)?.send('browser:audio-state-changed', {
      browserPageId,
      audible
    })
  }

  /** Session rows carry sound flags only when set, so silent pages and older readers see none. */
  getBrowserPageAudioRowFields(browserPageId: string): { audible?: true; audioMuted?: true } {
    const webContentsId = this.listedPages.listedPageGuestId(browserPageId)
    const guest = webContentsId === undefined ? undefined : webContents.fromId(webContentsId)
    if (!guest || guest.isDestroyed()) {
      // A page freed for memory keeps its tab and the mute it wakes with.
      return this.mutedOffscreenPageIds.has(browserPageId) ? { audioMuted: true } : {}
    }
    return {
      ...(guest.isCurrentlyAudible() ? { audible: true as const } : {}),
      ...(guest.isAudioMuted() ? { audioMuted: true as const } : {})
    }
  }
}
