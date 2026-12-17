import { readProposedPaneFitDimensions, safeFit } from '@/lib/pane-manager/terminal-fit/pane-fit'
import { isPaneAwaitingWebglAddon } from '@/lib/pane-manager/terminal-rendering/pane-webgl-renderer'
import {
  isTerminalWebglAddonLoadExhausted,
  primeTerminalWebglAddon,
  subscribeTerminalWebglAddonSettled
} from '@/lib/pane-manager/terminal-rendering/terminal-webgl-addon-loader'
import { pendingSpawnByPaneKey, pendingSpawnGenerationByPaneKey } from './spawn/pending-pane-spawn'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import type { ReattachPayloadContext } from './reattach/reattach-payload-context'

const WEBGL_SETTLE_WAIT_MS = 250

type PendingWebglWaitEntry = {
  promise: Promise<string | null>
  session: ConnectPanePtySession
  generation: unknown
  latestRun: () => Promise<string | null>
}

// Track only in-flight WebGL waits here so a failed spawn retrying before its own cleanup never reuses its failed promise.
const pendingWebglWaitByPaneKey = new Map<string, PendingWebglWaitEntry>()
// Cap each session to at most one bounded wait even if an attach throws and falls back to fresh spawn.
const timedOutWebglWaitSessions = new WeakSet<ConnectPanePtySession>()

export function shouldAwaitPaneWebglBeforeMeasure(session: ConnectPanePtySession): boolean {
  return (
    !session.disposed &&
    !timedOutWebglWaitSessions.has(session) &&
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
 * without invoking safeFit (safe to call inside a structural replay rebuild).
 */
export function awaitPaneWebglSettled(session: ConnectPanePtySession): Promise<boolean> {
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
    const release = (timedOut = false): void => {
      if (settled) {
        return
      }
      settled = true
      if (timedOut) {
        timedOutWebglWaitSessions.add(session)
      }
      clearTimeout(timer)
      unsubscribe()
      if (ownedConnectGrace) {
        session.transportConnectInFlightSince = null
      }
      const index = session.waitTeardowns.indexOf(onDispose)
      if (index !== -1) {
        session.waitTeardowns.splice(index, 1)
      }
      resolve(!session.disposed)
    }
    const onDispose = (): void => release(false)
    const unsubscribe = subscribeTerminalWebglAddonSettled(() => release(false))
    const timer = setTimeout(() => release(true), WEBGL_SETTLE_WAIT_MS)
    session.waitTeardowns.push(onDispose)
    void primeTerminalWebglAddon()
  })
}

/** Waits for WebGL to settle, then refits so callers outside structural rebuild read WebGL cell metrics. */
export function awaitPaneWebglBeforeMeasure(session: ConnectPanePtySession): Promise<boolean> {
  return awaitPaneWebglSettled(session).then((stillAlive) => {
    if (stillAlive && !session.disposed) {
      return safeFit(session.pane)
    }
    return false
  })
}

/** Synchronous fast path when WebGL is already settled; otherwise deduplicates active WebGL waits and refits before spawning. */
export function runAfterPaneWebglMeasure(
  session: ConnectPanePtySession,
  run: () => Promise<string | null>
): Promise<string | null> {
  if (!shouldAwaitPaneWebglBeforeMeasure(session)) {
    refreshSessionDimensionsFromFit(session)
    return run()
  }
  const pendingKey = typeof session.pendingSpawnKey === 'string' ? session.pendingSpawnKey : null
  const existing = pendingKey ? pendingWebglWaitByPaneKey.get(pendingKey) : undefined
  if (
    pendingKey &&
    existing &&
    !existing.session.disposed &&
    existing.generation === session.tabGeneration
  ) {
    // Same active session competing wake: adopt latest startupOverride/options while keeping one transport.connect.
    if (existing.session === session) {
      existing.latestRun = run
    }
    return existing.promise
  }
  const entry: PendingWebglWaitEntry = {
    promise: Promise.resolve(null),
    session,
    generation: session.tabGeneration,
    latestRun: run
  }
  const relinquishWaitOwnership = (): void => {
    const teardownIndex = session.waitTeardowns.indexOf(relinquishWaitOwnership)
    if (teardownIndex !== -1) {
      session.waitTeardowns.splice(teardownIndex, 1)
    }
    if (!pendingKey) {
      return
    }
    if (pendingWebglWaitByPaneKey.get(pendingKey) === entry) {
      pendingWebglWaitByPaneKey.delete(pendingKey)
    }
    if (pendingSpawnByPaneKey.get(pendingKey) === entry.promise) {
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
      return entry.latestRun()
    })
    .finally(relinquishWaitOwnership)
  entry.promise = waitPromise
  if (pendingKey) {
    pendingWebglWaitByPaneKey.set(pendingKey, entry)
    pendingSpawnByPaneKey.set(pendingKey, waitPromise)
    pendingSpawnGenerationByPaneKey.set(pendingKey, session.tabGeneration)
    // Remove wait ownership synchronously on disposal so a same-tick remount never inherits a dead promise.
    session.waitTeardowns.push(relinquishWaitOwnership)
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

/** Reserves the serialized replay slot synchronously, waits for WebGL without queuing a deferred safeFit, and aligns cols only for capture-less replays. */
export function runStructuralReattachAfterWebgl(
  session: ConnectPanePtySession,
  payload: Pick<
    ReattachPayloadContext,
    'isCurrentReattachPayload' | 'connectResult' | 'prefetchedParkModelSnapshot'
  >,
  apply: () => Promise<void>,
  afterRestore: () => Promise<void>
): Promise<void> {
  const resizeToProposedBeforeApply = Boolean(
    payload.connectResult?.replay &&
    !payload.connectResult.snapshot &&
    !payload.prefetchedParkModelSnapshot &&
    !payload.connectResult.coldRestore
  )
  return session.structuralReplayCoordinator.run(
    async () => {
      if (shouldAwaitPaneWebglBeforeMeasure(session)) {
        await awaitPaneWebglSettled(session)
        if (!payload.isCurrentReattachPayload()) {
          return
        }
        // Only capture-less replay writes into the current grid; snapshot/modelSnapshot/coldRestore own their own clear/resize order.
        if (resizeToProposedBeforeApply) {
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
      }
      await apply()
    },
    { shouldRestore: payload.isCurrentReattachPayload, afterRestore }
  )
}
