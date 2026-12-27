import {
  acquireElectronDebugger,
  type ElectronDebuggerLease
} from '../../cdp/debugger/electron-debugger-lease'
import { guestSiteMediaFeatures } from '../../cdp/debugger/guest-page-emulation'
import type { BrowserSiteColorScheme } from '#shared/browser/site-settings/browser-site-display'
import { errorMessage } from '#shared/errors/error-message'

export type GuestColorSchemeLease = {
  lease: ElectronDebuggerLease
  stopWatchingDetach: () => void
  /** An active site override must be cleared when leaving the site. */
  standing: boolean
}

export function applyGuestColorScheme(args: {
  guest: Electron.WebContents
  colorScheme: BrowserSiteColorScheme | undefined
  current: GuestColorSchemeLease | null
  setLease: (next: GuestColorSchemeLease | null) => void
}): void {
  const { guest, colorScheme, current, setLease } = args
  if (!colorScheme && !current?.standing) {
    return
  }
  const state = current ?? acquireColorSchemeLease(guest, setLease)
  if (!state) {
    return
  }
  state.standing = colorScheme !== undefined
  // Reapply on navigation because an agent's setEmulatedMedia replaces all emulated features.
  guest.debugger
    .sendCommand('Emulation.setEmulatedMedia', {
      features: guestSiteMediaFeatures(guest, colorScheme)
    })
    .catch((error: unknown) => {
      console.warn('[browser-site-display] failed to set the page color scheme', {
        guestWebContentsId: guest.id,
        error: errorMessage(error)
      })
    })
}

export function releaseGuestColorSchemeLease(state: GuestColorSchemeLease | null): void {
  if (!state) {
    return
  }
  try {
    state.stopWatchingDetach()
  } catch {
    // The guest may already be destroyed.
  } finally {
    try {
      state.lease.release()
    } catch {
      // The guest may already be destroyed.
    }
  }
}

// Keep a lifetime lease so an agent releasing its earlier lease cannot clear the scheme.
function acquireColorSchemeLease(
  guest: Electron.WebContents,
  setLease: (next: GuestColorSchemeLease | null) => void
): GuestColorSchemeLease | null {
  let lease: ElectronDebuggerLease
  try {
    lease = acquireElectronDebugger(guest)
  } catch (error) {
    // DevTools can prevent attachment; retry on the next navigation.
    console.warn('[browser-site-display] could not attach to set the page color scheme', {
      guestWebContentsId: guest.id,
      error: errorMessage(error)
    })
    return null
  }
  // DevTools detachment clears emulation; reacquire the lease on the next navigation.
  const onDetach = (): void => {
    setLease(null)
    releaseGuestColorSchemeLease(state)
  }
  guest.debugger.on('detach', onDetach)
  const state: GuestColorSchemeLease = {
    lease,
    stopWatchingDetach: () => guest.debugger.off('detach', onDetach),
    standing: false
  }
  setLease(state)
  return state
}
