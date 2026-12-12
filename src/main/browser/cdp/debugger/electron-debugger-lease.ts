import type { WebContents } from 'electron'
import { invalidateBrowserGuestDiscardProtection } from '../../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { forgetGuestFrameSessions } from '../input/guest-frame-input-sessions'

type DebuggerLeaseState = {
  attachedByLease: boolean
  owners: Set<symbol>
}

export type ElectronDebuggerLease = {
  release: () => void
}

const debuggerLeases = new WeakMap<WebContents, DebuggerLeaseState>()
const leaseDetachListeners = new Set<(webContents: WebContents) => void>()
const viewportOnlyAttaches = new WeakSet<WebContents>()

/** Orca attached this debugger only to emulate a viewport, which a page's next load reapplies. */
export function noteViewportOnlyDebuggerAttach(webContents: WebContents): void {
  viewportOnlyAttaches.add(webContents)
}

/** Another client now relies on the attachment, so it no longer holds viewport emulation alone. */
export function forgetViewportOnlyDebuggerAttach(webContents: WebContents): void {
  if (viewportOnlyAttaches.delete(webContents)) {
    invalidateBrowserGuestDiscardProtection(webContents)
  }
}

/** Freeing such a page loses nothing: its revived guest gets the viewport back on load. */
export function isDebuggerHeldOnlyForViewport(webContents: WebContents): boolean {
  return viewportOnlyAttaches.has(webContents) && !debuggerLeases.has(webContents)
}

/** Orca's own detach drops the page's device metrics; listeners put a held size back. */
export function onElectronDebuggerLeaseDetached(
  listener: (webContents: WebContents) => void
): () => void {
  leaseDetachListeners.add(listener)
  return () => leaseDetachListeners.delete(listener)
}

export function acquireElectronDebugger(webContents: WebContents): ElectronDebuggerLease {
  if (webContents.isDestroyed()) {
    throw new Error('Browser tab is no longer available')
  }

  const dbg = webContents.debugger
  let state = debuggerLeases.get(webContents)
  if (!state) {
    state = { attachedByLease: false, owners: new Set() }
    debuggerLeases.set(webContents, state)
  }

  if (!dbg.isAttached()) {
    dbg.attach('1.3')
    state.attachedByLease = true
    invalidateBrowserGuestDiscardProtection(webContents)
  } else if (state.owners.size === 0 && viewportOnlyAttaches.has(webContents)) {
    invalidateBrowserGuestDiscardProtection(webContents)
  }

  const owner = Symbol('electron-debugger-lease')
  state.owners.add(owner)
  let released = false

  return {
    release: () => {
      if (released) {
        return
      }
      released = true
      state.owners.delete(owner)
      if (state.owners.size > 0) {
        return
      }
      debuggerLeases.delete(webContents)
      if (!state.attachedByLease || webContents.isDestroyed() || !dbg.isAttached()) {
        if (viewportOnlyAttaches.has(webContents) && !webContents.isDestroyed()) {
          invalidateBrowserGuestDiscardProtection(webContents)
        }
        return
      }
      try {
        dbg.detach()
        viewportOnlyAttaches.delete(webContents)
        forgetGuestFrameSessions(webContents)
      } catch {
        // The tab may be destroyed or debugger ownership may have changed.
        return
      }
      for (const listener of leaseDetachListeners) {
        try {
          listener(webContents)
        } catch {
          // One listener's failure must not skip the others or fail the release.
        }
      }
    }
  }
}
