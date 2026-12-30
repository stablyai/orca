import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { safeFitAndThen } from '@/lib/pane-manager/terminal-fit/pane-fit'
import { getFitOverrideForPty } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { resolvePositiveTerminalDimensions } from '../../snapshots/terminal-snapshot-replay-paint'

import type { ReattachPayloadContext } from './reattach-payload-context'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

/** Takes the replay's capture grid without forwarding that resize to the PTY. */
export function resizePaneForReplay(
  session: Pick<ConnectPanePtySession, 'pane' | 'suppressStructuralReplayPtyResize'>,
  cols: number,
  rows: number
): boolean {
  const { terminal } = session.pane
  // A host snapshot can confirm a prewarmed grid before we decide whether to skip its frame.
  const ptyId = session.pane.container?.dataset?.ptyId
  if (ptyId && !getFitOverrideForPty(ptyId)) {
    session.pane.fitAddon.adoptPrewarmGrid?.(session.pane, cols, rows)
  }
  if (terminal.cols === cols && terminal.rows === rows) {
    return false
  }
  session.suppressStructuralReplayPtyResize = true
  try {
    terminal.resize(cols, rows)
    return true
  } finally {
    session.suppressStructuralReplayPtyResize = false
  }
}

/** Records a too-wide alt frame the reattach replay omitted, keyed by its capture width. */
export function noteReattachAltFrameSkip(
  ctx: ReattachPayloadContext,
  skip: boolean,
  captureCols: number | undefined
): boolean {
  if (skip) {
    ctx.skippedAltFrameCaptureCols = captureCols ?? null
  }
  return skip
}

// Module-level helper avoids capturing ReattachPayloadContext (connectResult/snapshot) in the deferred fit WeakMap.
function createDeferredReattachContinuation(
  session: Pick<ConnectPanePtySession, 'pane' | 'markHiddenOutputRestoreNeeded'>,
  gridPush: { shouldContinue: () => boolean; continuation: () => void },
  skippedAltFrameCaptureCols: number | null
): () => void {
  return () => {
    gridPush.continuation()
    // Why: a fit that lands back on the capture grid sends only a same-size SIGWINCH, which apps like OpenTUI ignore; the model still holds the omitted frame.
    if (gridPush.shouldContinue() && skippedAltFrameCaptureCols === session.pane.terminal.cols) {
      session.markHiddenOutputRestoreNeeded()
    }
  }
}

function resolvePaintedSnapshotDimensions(
  ctx: ReattachPayloadContext
): { cols: number; rows: number } | null {
  if (!ctx.reattachPayloadApplied || ctx.skippedAltFrameCaptureCols !== null) {
    return null
  }
  if (ctx.connectResult?.snapshot) {
    return resolvePositiveTerminalDimensions(
      ctx.connectResult.snapshotCols,
      ctx.connectResult.snapshotRows
    )
  }
  if (ctx.revealFollowsTerminalPark && ctx.prefetchedParkModelSnapshot) {
    return resolvePositiveTerminalDimensions(
      ctx.prefetchedParkModelSnapshot.cols,
      ctx.prefetchedParkModelSnapshot.rows
    )
  }
  return null
}

export type ReattachGridFitSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    'createReattachGridPush' | 'pendingReattachFit' | 'markHiddenOutputRestoreNeeded'
  >

/** Fits a reattached pane and pushes the resulting grid to its PTY. */
export async function fitReattachedPaneToGrid(
  session: ReattachGridFitSession,
  ctx: ReattachPayloadContext
): Promise<void> {
  const paintedSnapshotDimensions = resolvePaintedSnapshotDimensions(ctx)
  // Release multi-hundred-KB snapshot/replay buffers once painted so nothing downstream can pin them.
  ctx.connectResult = null
  ctx.prefetchedParkModelSnapshot = null
  if (!ctx.isCurrentReattachPayload()) {
    return
  }
  const reattachPtyId = session.transport.getPtyId()
  if (!reattachPtyId) {
    return
  }
  if (getFitOverrideForPty(reattachPtyId)) {
    if (ctx.isCurrentReattachPayload() && !isRemoteRuntimePtyId(reattachPtyId)) {
      window.api.pty.signal(reattachPtyId, 'SIGWINCH')
    }
    return
  }
  const gridPush = session.createReattachGridPush(ctx.attemptGeneration, reattachPtyId, {
    paintedSnapshotDimensions
  })
  const continuation = createDeferredReattachContinuation(
    session,
    gridPush,
    ctx.skippedAltFrameCaptureCols
  )
  const fit = safeFitAndThen(session.pane, 'reattach-pty-resize', continuation, {
    shouldContinue: gridPush.shouldContinue,
    retryIfUnmeasurable: true,
    // Hidden floating panels must defer grid push through reveal or leave the PTY pinned at replay geometry.
    deferIfHidden: true
  })
  session.pendingReattachFit = fit
  try {
    // Verify applied size in the continuation reached by both immediate and reveal-deferred fits.
    await fit.completion
  } finally {
    if (session.pendingReattachFit === fit) {
      session.pendingReattachFit = null
    }
  }
}

/** ConPTY blanking covers the visible destination even when history uses a shorter grid. */
export function readColdRestoreDestinationRows(pane: ManagedPane): number {
  const rows = pane.terminal.rows
  try {
    const proposedRows = pane.fitAddon.proposeDimensions()?.rows
    if (proposedRows !== undefined && Number.isFinite(proposedRows)) {
      return Math.max(rows, proposedRows)
    }
  } catch {
    // Keep the current grid when the pane cannot be measured.
  }
  return rows
}
