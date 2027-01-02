import {
  RESET_BRACKETED_PASTE,
  RESET_GRAPHIC_RENDITION,
  RESET_MOUSE_TRACKING,
  RELEASE_SYNCHRONIZED_OUTPUT
} from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { writeTerminalColorState } from '@/lib/pane-manager/terminal-rendering/terminal-color-state-apply'
import type { PtyBufferSnapshot, PtyConnectResult } from '../../pty-transport/pty-transport-types'
import { restoredSnapshotPaintsPrintableContent } from '../../snapshots/restored-snapshot-coverage'
import {
  buildMainModelSnapshotReplayWrites,
  hasPositiveTerminalDimensions,
  readProposedTerminalCols,
  resolvePositiveTerminalDimensions,
  shouldSkipAltFrameForWidthMismatch
} from '../../snapshots/terminal-snapshot-replay-paint'
import { scrollEndedPaneOutputAway } from './kept-pane-output'
import { ackPaintedColdRestore } from './painted-cold-restore-ack'
import type { createPlaceholderImageReplay } from './placeholder-image-restore'
import { noteReattachAltFrameSkip, resizePaneForReplay } from './reattach-grid-fit'
import type { ReattachPayloadContext } from './reattach-payload-context'
import type { ReattachPayloadSession } from './reattach-payload-session'

const CLEAR_SCREEN_AND_SCROLLBACK = `${RELEASE_SYNCHRONIZED_OUTPUT}${RESET_GRAPHIC_RENDITION}\x1b[2J\x1b[3J\x1b[H`

type ReplayText = Pick<
  ReturnType<typeof createPlaceholderImageReplay>,
  'writeReplayText' | 'writeEscapeTail'
>

/** Paints the daemon's own screen snapshot. Resolves false once the payload is stale. */
export async function paintDaemonSnapshot(
  session: ReattachPayloadSession,
  ctx: ReattachPayloadContext,
  result: PtyConnectResult,
  snapshot: string,
  { writeReplayText, writeEscapeTail }: ReplayText
): Promise<boolean> {
  const snapshotPrefixAnsi = result.snapshotPrefixAnsi
  const snapshotFrameAnsi = result.snapshotFrameAnsi
  const snapshotFrameRestoreAnsi = result.snapshotFrameRestoreAnsi
  const hasSplitDaemonAltFrame =
    typeof snapshotPrefixAnsi === 'string' &&
    snapshotPrefixAnsi.length > 0 &&
    typeof snapshotFrameAnsi === 'string' &&
    snapshotFrameAnsi.length > 0
  const daemonSnapshotReplay = hasSplitDaemonAltFrame
    ? snapshotPrefixAnsi + snapshotFrameAnsi
    : snapshot
  const paintsContent = restoredSnapshotPaintsPrintableContent({ data: daemonSnapshotReplay })
  // A blank image backs no position, so output it is followed by must keep its own numbering.
  const earlyOutput = paintsContent ? result.earlyOutput : undefined
  const { snapshotSeq, snapshotKittyKeyboardFlags } = earlyOutput ?? result
  session.rememberReattachPayloadAgentSignal(daemonSnapshotReplay)
  // Replay at capture geometry to preserve wraps; suppress layout-only resize forwarding so it cannot SIGWINCH the host TUI (#7279).
  const snapshotDimensions = resolvePositiveTerminalDimensions(
    result.snapshotCols,
    result.snapshotRows
  )
  // A narrower grid would rewrap output that stays in the pane and push its oldest lines out.
  if (!scrollEndedPaneOutputAway(session)) {
    if (snapshotDimensions) {
      resizePaneForReplay(session, snapshotDimensions.cols, snapshotDimensions.rows)
    }
    session.writeReplayData(
      `${CLEAR_SCREEN_AND_SCROLLBACK}${RESET_MOUSE_TRACKING}${RESET_BRACKETED_PASTE}`
    )
  }
  // Why: re-arm the kitty keyboard mirror from the snapshot preamble so Option chords keep their encoding after a window reload.
  session.applySnapshotKittyKeyboardModes(daemonSnapshotReplay, {
    kittyKeyboardFlags: snapshotKittyKeyboardFlags,
    snapshotSeq
  })
  // Drop clipped foreign-width live frames for SIGWINCH repaint; dead owners retain history without showing a frozen frame as live.
  const daemonAltFrameSkippable =
    hasSplitDaemonAltFrame &&
    typeof snapshotFrameRestoreAnsi === 'string' &&
    noteReattachAltFrameSkip(
      ctx,
      shouldSkipAltFrameForWidthMismatch(
        result.snapshotCols,
        readProposedTerminalCols(session.pane)
      ),
      result.snapshotCols
    )
  const groundDaemonSnapshot =
    Boolean(result.coldRestore) ||
    (!session.shouldPreserveAgentReattachModes() &&
      !(result.isAlternateScreen ?? session.kittyKeyboardModes.isAlternateScreen))
  const pendingReplayText = writeReplayText([
    `${groundDaemonSnapshot ? RESET_GRAPHIC_RENDITION : ''}${
      daemonAltFrameSkippable ? snapshotPrefixAnsi + snapshotFrameRestoreAnsi : daemonSnapshotReplay
    }`
  ])
  if (pendingReplayText && !(await pendingReplayText)) {
    return false
  }
  session.writeReplayEpilogue(
    session.chooseReattachReplayReset(
      daemonSnapshotReplay,
      Boolean(result.coldRestore),
      result.isAlternateScreen,
      result.snapshotTerminalOwner
    )
  )
  if (result.pendingEscapeTailAnsi) {
    // Why last: re-arm the dangling mid-escape after the reset (whose ESC would abort it) so the live continuation completes it (#7329).
    writeEscapeTail(result.pendingEscapeTailAnsi)
  }
  session.earlyOutput = earlyOutput
    ? { ...earlyOutput, streamGeneration: ctx.attemptGeneration }
    : null
  // The initial attach backlog can contain bytes already painted by this snapshot.
  // Output that arrived during this attach is still held back.
  session.restoredSnapshot.noteAsked(ctx.ptyId)
  session.restoredSnapshot.set(ctx.ptyId, { seq: snapshotSeq }, paintsContent)
  session.rendererSequence.record({ seq: snapshotSeq })
  if (typeof snapshotSeq === 'number') {
    session.streamPosition.anchor(ctx.ptyId, snapshotSeq, result.pendingEscapeTailAnsi ?? '')
  }
  session.sendFocusedReattachFocusInAfterReplay(ctx.ptyId, ctx.attemptGeneration)
  if (result.coldRestore) {
    // Snapshot superseded the cold-restore payload; ack so the daemon doesn't redeliver it.
    ackPaintedColdRestore(session, ctx.ptyId)
  }
  return true
}

/** Paints main's model of a parked terminal. Resolves false once the payload is stale. */
export async function paintParkedModelSnapshot(
  session: ReattachPayloadSession,
  ctx: ReattachPayloadContext,
  modelSnapshot: PtyBufferSnapshot,
  { writeReplayText, writeEscapeTail }: ReplayText
): Promise<boolean> {
  // Scan/reset needs composed snapshot bytes; actual writes use alt-screen choreography to preserve scrollback.
  const modelData = `${modelSnapshot.scrollbackAnsi ?? ''}${modelSnapshot.data}`
  session.rememberReattachPayloadAgentSignal(modelData, modelSnapshot.lastTitle)
  const modelCols = modelSnapshot.cols
  const modelRows = modelSnapshot.rows
  if (hasPositiveTerminalDimensions(modelCols, modelRows)) {
    // Why: replay at the snapshot's own dimensions (see the daemon-snapshot branch, #7279).
    resizePaneForReplay(session, modelCols, modelRows)
  }
  session.applySnapshotKittyKeyboardModes(modelData, {
    kittyKeyboardFlags: modelSnapshot.kittyKeyboardFlags,
    snapshotSeq: modelSnapshot.seq
  })
  // Share alt-screen rebuild with model snapshots; nesting replay coordinators here would deadlock.
  const pendingReplayText = writeReplayText(
    buildMainModelSnapshotReplayWrites(modelSnapshot, {
      skipAltFrame: noteReattachAltFrameSkip(
        ctx,
        shouldSkipAltFrameForWidthMismatch(modelCols, readProposedTerminalCols(session.pane)),
        modelCols
      ),
      paneOnAlternateScreen: session.isPaneOnAlternateScreen()
    })
  )
  if (pendingReplayText && !(await pendingReplayText)) {
    return false
  }
  session.writeReplayEpilogue(
    session.chooseReattachReplayReset(
      modelData,
      Boolean(ctx.connectResult?.coldRestore),
      modelSnapshot.alternateScreen ?? ctx.connectResult?.isAlternateScreen,
      modelSnapshot.terminalOwner,
      modelSnapshot.lastTitle
    )
  )
  // Parking discarded this xterm's palette mutations; the image cannot carry them.
  writeTerminalColorState(session.pane.terminal, modelSnapshot.colorState)
  if (modelSnapshot.pendingEscapeTailAnsi) {
    // Why last: re-arm the dangling mid-escape after the reset so the live continuation completes it (#7329).
    writeEscapeTail(modelSnapshot.pendingEscapeTailAnsi)
  }
  // Why: main sampled its delivery backlog with the snapshot; the baseline drops/slices deferred and live chunks the snapshot already covers.
  session.restoredSnapshot.noteAsked(ctx.ptyId)
  session.restoredSnapshot.set(
    ctx.ptyId,
    modelSnapshot,
    restoredSnapshotPaintsPrintableContent(modelSnapshot)
  )
  session.rendererSequence.record(modelSnapshot)
  if (typeof modelSnapshot.seq === 'number') {
    session.streamPosition.anchor(
      ctx.ptyId,
      modelSnapshot.seq,
      modelSnapshot.pendingEscapeTailAnsi ?? ''
    )
  }
  session.sendFocusedReattachFocusInAfterReplay(ctx.ptyId, ctx.attemptGeneration)
  if (ctx.connectResult?.coldRestore) {
    ackPaintedColdRestore(session, ctx.ptyId)
  }
  return true
}

/** Paints the relay's raw output replay. Resolves false once the payload is stale. */
export async function paintRelayReplay(
  session: ReattachPayloadSession,
  ctx: ReattachPayloadContext,
  result: PtyConnectResult,
  replay: string,
  { writeReplayText }: ReplayText
): Promise<boolean> {
  session.rememberReattachPayloadAgentSignal(replay)
  // Relay replay may overlap xterm's pre-disconnect content; clear first to avoid duplication.
  session.writeReplayData(CLEAR_SCREEN_AND_SCROLLBACK)
  // Replay Kitty pushes with set semantics to avoid stack growth; fresh mirrors stay unproven for negotiations predating replay.
  session.kittyKeyboardModes.adoptSnapshot(replay, undefined)
  const pendingReplayText = writeReplayText([
    `${result.coldRestore ? RESET_GRAPHIC_RENDITION : ''}${replay}`
  ])
  if (pendingReplayText && !(await pendingReplayText)) {
    return false
  }
  session.writeReplayEpilogue(
    session.chooseReattachReplayReset(replay, Boolean(result.coldRestore), result.isAlternateScreen)
  )
  session.sendFocusedReattachFocusInAfterReplay(ctx.ptyId, ctx.attemptGeneration)
  if (result.coldRestore) {
    ackPaintedColdRestore(session, ctx.ptyId)
  }
  return true
}
