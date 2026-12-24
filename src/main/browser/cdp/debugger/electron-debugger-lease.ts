import type { WebContents } from 'electron'
import { invalidateBrowserGuestDiscardProtection } from '../../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { forgetGuestFrameSessions } from '../input/guest-frame-input-sessions'

type DebuggerLeaseState = {
  attachedByLease: boolean
  owners: Set<symbol>
  screencastOwners: Set<symbol>
}

export type ElectronDebuggerLease = {
  release: () => void
}

export type ElectronDebuggerLeaseOptions = {
  /** True when held by an active screencast keeping frames compositing at stream rate. */
  screencast?: boolean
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

/** True while an active screencast keeps the debugger attached and frames ticking at stream rate. */
export function hasActiveScreencastDebuggerLease(webContents: WebContents): boolean {
  if (webContents.isDestroyed() || webContents.debugger?.isAttached?.() === false) {
    return false
  }
  return (debuggerLeases.get(webContents)?.screencastOwners.size ?? 0) > 0
}

/** Orca's own detach drops the page's device metrics; listeners put a held size back. */
export function onElectronDebuggerLeaseDetached(
  listener: (webContents: WebContents) => void
): () => void {
  leaseDetachListeners.add(listener)
  return () => leaseDetachListeners.delete(listener)
}

/** A caller that reuses the attachment without a lease keeps it when the last lease releases. */
export function keepElectronDebuggerAttached(webContents: WebContents): void {
  const state = debuggerLeases.get(webContents)
  if (state) {
    state.attachedByLease = false
  }
}

export function acquireElectronDebugger(
  webContents: WebContents,
  options: ElectronDebuggerLeaseOptions = {}
): ElectronDebuggerLease {
  if (webContents.isDestroyed()) {
    throw new Error('Browser tab is no longer available')
  }

  const dbg = webContents.debugger
  let state = debuggerLeases.get(webContents)
  if (!state) {
    state = { attachedByLease: false, owners: new Set(), screencastOwners: new Set() }
    debuggerLeases.set(webContents, state)
  }

  if (!dbg.isAttached()) {
    // No frame session or cached pointer route from a prior attachment survives a fresh attach.
    forgetGuestFrameSessions(webContents)
    dbg.attach('1.3')
    state.attachedByLease = true
    invalidateBrowserGuestDiscardProtection(webContents)
  } else if (state.owners.size === 0 && viewportOnlyAttaches.has(webContents)) {
    invalidateBrowserGuestDiscardProtection(webContents)
  }

  const owner = Symbol('electron-debugger-lease')
  state.owners.add(owner)
  if (options.screencast) {
    state.screencastOwners.add(owner)
  }
  let released = false

  return {
    release: () => {
      if (released) {
        return
      }
      released = true
      state.owners.delete(owner)
      state.screencastOwners.delete(owner)
      if (state.owners.size > 0) {
        return
      }
      debuggerLeases.delete(webContents)
      const detachedExternally = webContents.isDestroyed() || !dbg.isAttached()
      if (!state.attachedByLease || detachedExternally) {
        if (detachedExternally) {
          forgetGuestFrameSessions(webContents)
        }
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
        forgetGuestFrameSessions(webContents)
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
