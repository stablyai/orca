import type { DesktopPairingNotification } from '#shared/remote-runtime/pairing/desktop-pairing-notification'
import type { PairedDevicesChange } from './device-registry-store'

/** Tells the desktop shell about pairing. Headless serve sets no listener. */
export class PairingNotices {
  private desktopListener: ((notification: DesktopPairingNotification) => void) | null = null
  // Registry instances are replaced on restart, so the listener lives here and is rebound per instance.
  private pairedDevicesListener: (() => void) | null = null

  constructor(private readonly host: { relayedPhonesChanged: () => void }) {}

  setDesktopListener(listener: ((notification: DesktopPairingNotification) => void) | null): void {
    this.desktopListener = listener
  }

  setPairedDevicesListener(listener: (() => void) | null): void {
    this.pairedDevicesListener = listener
  }

  notifyDesktop(notification: DesktopPairingNotification): boolean {
    if (!this.desktopListener) {
      return false
    }
    try {
      this.desktopListener(notification)
      return true
    } catch (error) {
      console.error('[runtime] Failed to report desktop pairing notification:', error)
      return false
    }
  }

  /** Every removal counts, a cascade or a disk edit too, so relayed servers drop that phone. */
  pairedDevicesChanged(change?: PairedDevicesChange): void {
    if (!change?.labelOnly) {
      this.host.relayedPhonesChanged()
    }
    this.pairedDevicesListener?.()
  }
}
