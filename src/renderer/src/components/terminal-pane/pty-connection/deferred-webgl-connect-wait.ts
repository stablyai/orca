import { readProposedPaneFitDimensions, safeFit } from '@/lib/pane-manager/terminal-fit/pane-fit'
import { isPaneAwaitingWebglAddon } from '@/lib/pane-manager/terminal-rendering/pane-webgl-renderer'
import {
  isTerminalWebglAddonLoadExhausted,
  primeTerminalWebglAddon,
  subscribeTerminalWebglAddonSettled
} from '@/lib/pane-manager/terminal-rendering/terminal-webgl-addon-loader'
import { pendingSpawnByPaneKey, pendingSpawnGenerationByPaneKey } from './spawn/pending-pane-spawn'
import type { ConnectPanePtySession } from './connect-pane-pty-session'

const WEBGL_SETTLE_WAIT_MS = 250
// Track only in-flight WebGL waits here so a failed spawn retrying before its own cleanup never reuses its failed promise.
const pendingWebglWaitByPaneKey = new Map<string, Promise<string | null>>()

export function shouldAwaitPaneWebglBeforeMeasure(session: ConnectPanePtySession): boolean {
  return (
    !session.disposed &&
    isPaneAwaitingWebglAddon(session.pane) &&
    !isTerminalWebglAddonLoadExhausted()
  )
}

export function refreshSessionDimensionsFromFit(session: ConnectPanePtySession): boolean {
  if (session.disposed) {
    return false
  }
  if (safeFit(session.pane) && session.pane.terminal.cols > 0 && session.pane.terminal.rows > 0) {
    session.cols = session.pane.terminal.cols
    session.rows = session.pane.terminal.rows
    return true
  }
  return false
}

/**
 * Waits once (up to 250ms, cancellable on disposal) for an eligible pane's in-flight WebGL addon
 * before measuring dimensions, then refits so callers read WebGL cell metrics.
 */
export function awaitPaneWebglBeforeMeasure(session: ConnectPanePtySession): Promise<boolean> {
  if (!shouldAwaitPaneWebglBeforeMeasure(session)) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    // Keep input-recovery grace active during the bounded WebGL wait so early typing cannot remount a healthy pane.
    const ownedConnectGrace = session.transportConnectInFlightSince === null
    if (ownedConnectGrace) {
      session.transportConnectInFlightSince = Date.now()
    }
    let settled = false
    const release = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      unsubscribe()
      if (ownedConnectGrace) {
        session.transportConnectInFlightSince = null
      }
      const index = session.waitTeardowns.indexOf(release)
      if (index !== -1) {
        session.waitTeardowns.splice(index, 1)
      }
      resolve(!session.disposed)
    }
    const unsubscribe = subscribeTerminalWebglAddonSettled(release)
    const timer = setTimeout(release, WEBGL_SETTLE_WAIT_MS)
    session.waitTeardowns.push(release)
    void primeTerminalWebglAddon()
  }).then((stillAlive) => {
    if (stillAlive && !session.disposed) {
      return safeFit(session.pane)
    }
    return false
  })
}

/** Synchronous fast path when WebGL is already settled; otherwise deduplicates in-flight WebGL waits and refits before spawning. */
export function runAfterPaneWebglMeasure(
  session: ConnectPanePtySession,
  run: () => Promise<string | null>
): Promise<string | null> {
  if (!shouldAwaitPaneWebglBeforeMeasure(session)) {
    refreshSessionDimensionsFromFit(session)
    return run()
  }
  const pendingKey = typeof session.pendingSpawnKey === 'string' ? session.pendingSpawnKey : null
  const existingWebglWait = pendingKey ? pendingWebglWaitByPaneKey.get(pendingKey) : undefined
  if (
    pendingKey &&
    existingWebglWait &&
    pendingSpawnGenerationByPaneKey.get(pendingKey) === session.tabGeneration
  ) {
    // Share only an active WebGL wait across competing wakes; never hijack a failed spawn's retry.
    return existingWebglWait
  }
  const relinquishWaitOwnership = (): void => {
    if (!pendingKey) {
      return
    }
    if (pendingWebglWaitByPaneKey.get(pendingKey) === waitPromise) {
      pendingWebglWaitByPaneKey.delete(pendingKey)
    }
    if (pendingSpawnByPaneKey.get(pendingKey) === waitPromise) {
      pendingSpawnByPaneKey.delete(pendingKey)
      pendingSpawnGenerationByPaneKey.delete(pendingKey)
    }
  }
  const waitPromise: Promise<string | null> = awaitPaneWebglBeforeMeasure(session)
    .then((fitted) => {
      relinquishWaitOwnership()
      if (session.disposed) {
        return null
      }
      if (fitted && session.pane.terminal.cols > 0 && session.pane.terminal.rows > 0) {
        session.cols = session.pane.terminal.cols
        session.rows = session.pane.terminal.rows
      }
      return run()
    })
    .finally(relinquishWaitOwnership)
  if (pendingKey) {
    pendingWebglWaitByPaneKey.set(pendingKey, waitPromise)
    pendingSpawnByPaneKey.set(pendingKey, waitPromise)
    pendingSpawnGenerationByPaneKey.set(pendingKey, session.tabGeneration)
  }
  return waitPromise
}

/** Runs live/eager PTY attachment synchronously once WebGL is settled, or waits up to 250ms so the initial attach uses WebGL cols. */
export function runAfterPaneWebglAttachMeasure(
  session: ConnectPanePtySession,
  attach: () => void
): void {
  if (!shouldAwaitPaneWebglBeforeMeasure(session)) {
    refreshSessionDimensionsFromFit(session)
    attach()
    return
  }
  void awaitPaneWebglBeforeMeasure(session).then((fitted) => {
    if (session.disposed || session.transport.getPtyId()) {
      return
    }
    if (fitted && session.pane.terminal.cols > 0 && session.pane.terminal.rows > 0) {
      session.cols = session.pane.terminal.cols
      session.rows = session.pane.terminal.rows
    }
    attach()
  })
}

/** Reserves the serialized replay slot synchronously, waits for WebGL inside it, and aligns terminal cols for capture-less replays. */
export function runStructuralReattachAfterWebgl(
  session: ConnectPanePtySession,
  shouldRestore: () => boolean,
  apply: () => Promise<void>,
  afterRestore: () => Promise<void>
): Promise<void> {
  return session.structuralReplayCoordinator.run(
    async () => {
      if (shouldAwaitPaneWebglBeforeMeasure(session)) {
        await awaitPaneWebglBeforeMeasure(session)
        if (!shouldRestore()) {
          return
        }
        // safeFit defers while the coordinator rebuild is active; align terminal geometry directly from proposed WebGL dims.
        const proposed = readProposedPaneFitDimensions(session.pane)
        if (
          proposed &&
          proposed.cols > 0 &&
          proposed.rows > 0 &&
          (session.pane.terminal.cols !== proposed.cols ||
            session.pane.terminal.rows !== proposed.rows)
        ) {
          session.suppressStructuralReplayPtyResize = true
          try {
            session.pane.terminal.resize(proposed.cols, proposed.rows)
          } finally {
            session.suppressStructuralReplayPtyResize = false
          }
        }
      }
      await apply()
    },
    { shouldRestore, afterRestore }
  )
}
