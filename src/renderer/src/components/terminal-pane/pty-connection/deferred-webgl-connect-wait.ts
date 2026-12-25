import { getFitOverrideForPty } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { readProposedPaneFitDimensions } from '@/lib/pane-manager/terminal-fit/pane-fit'
import { isPaneAwaitingWebglAddon } from '@/lib/pane-manager/terminal-rendering/pane-webgl-renderer'
import {
  isTerminalWebglAddonLoadExhausted,
  primeTerminalWebglAddon,
  subscribeTerminalWebglAddonSettled
} from '@/lib/pane-manager/terminal-rendering/terminal-webgl-addon-loader'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import type { PaneSessionBase } from './pane-session-field-groups'
import type { ReattachPayloadContext } from './reattach/reattach-payload-context'

const WEBGL_SETTLE_WAIT_MS = 250

const timedOutWebglWaitSessions = new WeakSet<object>()

function shouldAwaitPaneWebglBeforeMeasure(session: PaneSessionBase): boolean {
  return (
    !session.disposed &&
    !timedOutWebglWaitSessions.has(session) &&
    isPaneAwaitingWebglAddon(session.pane) &&
    !isTerminalWebglAddonLoadExhausted()
  )
}

function awaitPaneWebglSettled(
  session: Pick<ConnectPanePtySession, 'transportConnectInFlightSince' | 'waitTeardowns' | 'pane'>
): Promise<void> {
  return new Promise<void>((resolve) => {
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
      resolve()
    }
    const onDispose = (): void => release(false)
    const unsubscribe = subscribeTerminalWebglAddonSettled(() => release(false))
    const timer = setTimeout(() => release(true), WEBGL_SETTLE_WAIT_MS)
    session.waitTeardowns.push(onDispose)
    if (!isPaneAwaitingWebglAddon(session.pane) || isTerminalWebglAddonLoadExhausted()) {
      release(false)
      return
    }
    void primeTerminalWebglAddon()
  })
}

type DeferredWebglConnectWaitSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    | 'structuralReplayCoordinator'
    | 'suppressStructuralReplayPtyResize'
    | 'transportConnectInFlightSince'
    | 'waitTeardowns'
  >

/** Unsized ANSI addresses the current grid. Snapshots instead supply their own capture dimensions. */
export function runStructuralReattachAfterWebgl(
  session: DeferredWebglConnectWaitSession,
  payload: Pick<
    ReattachPayloadContext,
    'isCurrentReattachPayload' | 'connectResult' | 'prefetchedParkModelSnapshot'
  > &
    Partial<Pick<ReattachPayloadContext, 'ptyId'>>,
  apply: () => Promise<void>,
  afterRestore: () => Promise<void>,
  afterPresent?: () => Promise<void>
): Promise<void> {
  const hasSnapshotDims =
    typeof payload.connectResult?.snapshotCols === 'number' &&
    payload.connectResult.snapshotCols > 0 &&
    typeof payload.connectResult?.snapshotRows === 'number' &&
    payload.connectResult.snapshotRows > 0
  const unsizedReplay = Boolean(
    payload.connectResult?.replay &&
    !hasSnapshotDims &&
    !payload.connectResult.snapshot &&
    !payload.prefetchedParkModelSnapshot &&
    !payload.connectResult.coldRestore
  )
  const resolveOwnerOverride = (): { cols: number; rows: number } | null => {
    const ptyId = payload.ptyId ?? session.pane.container?.dataset?.ptyId
    if (!ptyId) {
      return null
    }
    const override = getFitOverrideForPty(ptyId)
    return override ? { cols: override.cols, rows: override.rows } : null
  }
  return session.structuralReplayCoordinator.run(
    async () => {
      if (unsizedReplay) {
        if (!resolveOwnerOverride() && shouldAwaitPaneWebglBeforeMeasure(session)) {
          await awaitPaneWebglSettled(session)
          if (!payload.isCurrentReattachPayload()) {
            return
          }
        }
        const proposed = resolveOwnerOverride() ?? readProposedPaneFitDimensions(session.pane)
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
    {
      shouldStart: payload.isCurrentReattachPayload,
      shouldRestore: payload.isCurrentReattachPayload,
      afterRestore,
      afterPresent
    }
  )
}
