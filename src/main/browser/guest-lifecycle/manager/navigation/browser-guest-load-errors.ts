import type { BrowserLoadError } from '#shared/browser/workspaces/browser-workspace-types'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import type { BrowserGuestEventForwarder } from '../browser-guest-event-forwarder'

/** The load error each guest shows, and the one its running navigation hides until it commits. */
export class BrowserGuestLoadErrors {
  private readonly shownByGuestId = new Map<number, BrowserLoadError>()
  // Restore the optimistically hidden error if no page or other error takes its place.
  private readonly hiddenByGuestId = new Map<number, BrowserLoadError>()

  constructor(
    private readonly guestEvents: Pick<BrowserGuestEventForwarder, 'reportLoadFailure'>
  ) {}

  get(guestId: number): BrowserLoadError | undefined {
    return this.shownByGuestId.get(guestId)
  }

  // Redact Kagi tokens on every load-error path, including certificate failures.
  report(guestId: number, code: number, description: string, rawUrl: string): void {
    // A new error, such as a certificate's, takes the hidden one's place.
    this.hiddenByGuestId.delete(guestId)
    this.show(guestId, { code, description, validatedUrl: redactKagiSessionToken(rawUrl) })
  }

  /** A navigation started; false when no error was showing. */
  hide(guestId: number): boolean {
    const activeError = this.shownByGuestId.get(guestId)
    if (activeError === undefined) {
      return false
    }
    this.hiddenByGuestId.set(guestId, activeError)
    this.shownByGuestId.delete(guestId)
    return true
  }

  /** Loading stopped: show the error again that a navigation hid and nothing replaced; false when there is none. */
  restoreHidden(guestId: number): boolean {
    const clearedError = this.hiddenByGuestId.get(guestId)
    if (clearedError === undefined) {
      return false
    }
    this.hiddenByGuestId.delete(guestId)
    this.show(guestId, clearedError)
    return true
  }

  dropHidden(guestId: number): void {
    this.hiddenByGuestId.delete(guestId)
  }

  forgetGuest(guestId: number): void {
    this.shownByGuestId.delete(guestId)
    this.hiddenByGuestId.delete(guestId)
  }

  clear(): void {
    this.shownByGuestId.clear()
    this.hiddenByGuestId.clear()
  }

  private show(guestId: number, loadError: BrowserLoadError): void {
    this.shownByGuestId.set(guestId, loadError)
    this.guestEvents.reportLoadFailure(guestId, loadError)
  }
}
