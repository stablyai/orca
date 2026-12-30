import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  safeFit,
  safeFitAndThen,
  type SafeFitContinuationHandle
} from '@/lib/pane-manager/terminal-fit/pane-fit'
import { getFitOverrideForPty } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { waitForTerminalReplayWritesParsed } from '@/lib/pane-manager/terminal-replay/replay-guard'
import {
  POST_REPLAY_LIVE_AGENT_SNAPSHOT_RESET,
  POST_REPLAY_LIVE_SNAPSHOT_RESET,
  POST_REPLAY_LIVE_TUI_RESET,
  POST_REPLAY_DEAD_TUI_RESET,
  POST_REPLAY_REATTACH_RESET,
  RESET_AFTER_BYTE_GAP,
  buildKittyKeyboardRestore
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { LEAVE_SEQUENCE } from '#shared/terminal/output/terminal-covered-output-signals'
import { discardTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-queue-registry'
import {
  flushTerminalOutput,
  writeTerminalOutput
} from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { recordTerminalOutput } from '@/lib/pane-manager/terminal-scroll/pane-scroll'
import { presentPaneViewport } from '@/lib/pane-manager/terminal-rendering/pane-viewport-present'
import { writeTerminalColorState } from '@/lib/pane-manager/terminal-rendering/terminal-color-state-apply'
import type { TerminalColorState } from '../../../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import {
  buildMainModelSnapshotReplayWrites,
  hasPositiveTerminalDimensions,
  readProposedTerminalCols,
  shouldSkipAltFrameForWidthMismatch
} from '../../snapshots/terminal-snapshot-replay-paint'

import { HIDDEN_OUTPUT_RESTORE_UNAVAILABLE_WARNING } from './hidden-output-restore-limits'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import {
  restoredSnapshotPaintsPrintableContent,
  snapshotCarriesNoImage
} from '../../snapshots/restored-snapshot-coverage'
import { recordTerminalFreezeBreadcrumb } from '@/lib/pane-manager/render-health/terminal-freeze-breadcrumbs'

import { signalsOfDiscardedOutput } from './hidden-output-image-signals'
import type { HiddenOutputRestoreSnapshotSession } from './hidden-output-restore-snapshot-session'
import type { PtyBufferSnapshot } from '../../pty-transport/pty-transport-types'

export type HiddenOutputRestoreSnapshot = {
  pendingHiddenSnapshotFit: SafeFitContinuationHandle | null
  writeAbandonedRestoreGap: () => void
  writeRestoreUnavailableWarning: () => void
  ackHiddenOutputRestoreApplied: (ptyId: string, hiddenDropEpisode: number | null) => void
  /** Resolves with the seq of the newer image the pane kept instead, or undefined once painted. */
  applyMainBufferSnapshot: (snapshot: PtyBufferSnapshot) => Promise<number | undefined>
}

export function bindHiddenOutputRestoreSnapshot(session: HiddenOutputRestoreSnapshotSession): void {
  // Abandonment discards bytes the mirror already scanned; restore its Kitty flags into xterm after grounding.
  session.writeAbandonedRestoreGap = function (): void {
    // The CAN-led reset moves xterm's parser off the stream.
    session.streamPosition.invalidate({ grounded: true })
    session.writePtyOutputToXterm(
      `${RESET_AFTER_BYTE_GAP}${buildKittyKeyboardRestore(session.kittyKeyboardModes.snapshotFlags)}`,
      true
    )
  }

  session.writeRestoreUnavailableWarning = function (): void {
    // The reset must parse before both the warning and any foreground drain.
    session.writeAbandonedRestoreGap()
    if (!shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)) {
      return
    }
    writeTerminalOutput(session.pane.terminal, HIDDEN_OUTPUT_RESTORE_UNAVAILABLE_WARNING, {
      foreground: true,
      beforeWrite: session.beforeTerminalOutputWrite
    })
    const ptyId = session.transport.getPtyId()
    if (ptyId !== null) {
      session.hiddenDropEpisodes.discloseLatest(ptyId)
    }
    session.requestRemoteProgramRedraw('restore-unavailable')
  }

  // Ack only after paint: disposal during serialization/IPC leaves the gap unhealed. Remote streams bypass local main’s drop latch.
  session.ackHiddenOutputRestoreApplied = function (
    ptyId: string,
    hiddenDropEpisode: number | null
  ): void {
    if (!session.canUseMainBufferSnapshot(ptyId)) {
      return
    }
    window.api.pty.ackHiddenOutputRestoreApplied?.(ptyId, hiddenDropEpisode ?? undefined)
  }

  session.applyMainBufferSnapshot = async function (snapshot: {
    data: string
    frameRestoreAnsi?: string
    cols: number
    rows: number
    seq?: number
    pendingDeliveryStartSeq?: number
    alternateScreen?: boolean
    scrollbackAnsi?: string
    carriesNormalBuffer?: boolean
    pendingEscapeTailAnsi?: string
    kittyKeyboardFlags?: number
    terminalOwner?: 'shell'
    lastTitle?: string
    colorState?: TerminalColorState
  }): Promise<number | undefined> {
    const restorePtyId = session.transport.getPtyId()
    const restoreGeneration = session.hiddenRestore.generation
    if (session.hiddenOutputSnapshotScrollRestore) {
      session.cancelSnapshotScrollRestore()
    }
    const scrollRestore = {
      ptyId: restorePtyId,
      generation: restoreGeneration,
      valid: true,
      started: false
    }
    session.hiddenOutputSnapshotScrollRestore = scrollRestore
    const colsBeforeReplay = session.pane.terminal.cols
    const rowsBeforeReplay = session.pane.terminal.rows
    const hasSnapshotDimensions = hasPositiveTerminalDimensions(snapshot.cols, snapshot.rows)
    let skippedAltFrame = false
    let newerImageSeq: number | undefined
    let discardedSignals = ''
    try {
      await session.structuralReplayCoordinator.run(
        async () => {
          if (
            !scrollRestore.valid ||
            session.disposed ||
            session.transport.getPtyId() !== scrollRestore.ptyId ||
            session.hiddenRestore.generation !== scrollRestore.generation
          ) {
            return
          }
          // Decided here, in paint order: the host can push a newer image while this answer waits its turn.
          newerImageSeq = session.hiddenRestore.paintedPast(snapshot.seq)
          if (newerImageSeq !== undefined) {
            writeTerminalColorState(session.pane.terminal, snapshot.colorState)
            return
          }
          scrollRestore.started = true
          if (typeof snapshot.seq === 'number' && !snapshotCarriesNoImage(snapshot)) {
            session.hiddenRestore.beginReplay({
              seq: snapshot.seq,
              paintsContent: restoredSnapshotPaintsPrintableContent(snapshot),
              ...(typeof snapshot.pendingDeliveryStartSeq === 'number'
                ? { pendingDeliveryStartSeq: snapshot.pendingDeliveryStartSeq }
                : {})
            })
          }
          if (snapshotCarriesNoImage(snapshot)) {
            flushTerminalOutput(session.pane.terminal)
          } else {
            // The snapshot covers the queued bytes xterm never parsed; answer their 14t/16t like other dropped chunks.
            const discardedOutput = discardTerminalOutput(session.pane.terminal)
            for (const discarded of discardedOutput) {
              session.respondToDiscardedPixelSizeQueries(discarded.data)
            }
            discardedSignals = signalsOfDiscardedOutput(
              discardedOutput.map(({ data }) => data).join('')
            )
          }
          if (
            hasSnapshotDimensions &&
            (session.pane.terminal.cols !== snapshot.cols ||
              session.pane.terminal.rows !== snapshot.rows)
          ) {
            // Why: xterm parses writes later; hold snapshot dimensions until the FIFO sentinel completes so serialized wraps stay exact.
            session.suppressStructuralReplayPtyResize = true
            try {
              session.pane.terminal.resize(snapshot.cols, snapshot.rows)
            } finally {
              session.suppressStructuralReplayPtyResize = false
            }
          }
          // Scan application snapshot bytes before adopting owner-proven flags; reset bytes do not represent application negotiation.
          session.applySnapshotKittyKeyboardModes(
            `${snapshot.scrollbackAnsi ?? ''}${snapshot.data}`,
            {
              kittyKeyboardFlags: snapshot.kittyKeyboardFlags,
              snapshotSeq: snapshot.seq
            }
          )
          // Share alt-screen choreography with SSH reattach, where coordinator nesting would deadlock.
          skippedAltFrame =
            snapshot.alternateScreen === true &&
            snapshot.frameRestoreAnsi !== undefined &&
            shouldSkipAltFrameForWidthMismatch(
              snapshot.cols,
              readProposedTerminalCols(session.pane)
            )
          // Why: an imageless success is not proof the pane is empty; normal replay clears screen and scrollback.
          if (snapshotCarriesNoImage(snapshot)) {
            // An imageless result still follows a byte gap; ground its pen with the live profile because no repaint resets it.
            session.writeReplayData(RESET_AFTER_BYTE_GAP)
            session.requestRemoteProgramRedraw('restore-imageless')
          } else {
            for (const replayChunk of buildMainModelSnapshotReplayWrites(snapshot, {
              skipAltFrame: skippedAltFrame,
              paneOnAlternateScreen: session.isPaneOnAlternateScreen()
            })) {
              session.writeReplayData(replayChunk)
            }
          }
          const hasLiveAgent = session.hasLiveAgentReattachStatusOrTitleSignal(snapshot.lastTitle)
          // Match reattach’s fallback when alternateScreen is absent: xterm's buffer predates the queued replay, while the mirror has scanned the gap and this snapshot.
          const alternateScreen =
            snapshot.alternateScreen ?? session.kittyKeyboardModes.isAlternateScreen
          const postReplayReset =
            snapshot.terminalOwner === 'shell'
              ? alternateScreen
                ? POST_REPLAY_DEAD_TUI_RESET
                : POST_REPLAY_REATTACH_RESET
              : hasLiveAgent
                ? POST_REPLAY_LIVE_AGENT_SNAPSHOT_RESET
                : alternateScreen
                  ? POST_REPLAY_LIVE_TUI_RESET
                  : POST_REPLAY_LIVE_SNAPSHOT_RESET
          session.writeReplayEpilogue(postReplayReset)
          // The image cannot carry palette mutations the program made while this pane missed its bytes.
          writeTerminalColorState(session.pane.terminal, snapshot.colorState)
          const escapeTail = session.shownImageEscape.noteAnswerPainted(
            snapshot.pendingEscapeTailAnsi,
            snapshot.seq
          )
          if (escapeTail) {
            // Why last: snapshot taken mid-escape; re-arm as the FINAL replay write (any later ESC aborts it) so the live tail completes it, not render literally (Bug E / #7329).
            session.writeReplayData(escapeTail)
          }
          session.hiddenRendererStateDirty = false
          session.rendererSequence.record(snapshot)
          if (typeof snapshot.seq === 'number' && restorePtyId) {
            // The replay, pending escape tail included, leaves xterm exactly at the snapshot's position.
            session.streamPosition.anchor(
              restorePtyId,
              snapshot.seq,
              snapshot.pendingEscapeTailAnsi ?? ''
            )
          }
          recordTerminalOutput(session.pane.terminal)
          await waitForTerminalReplayWritesParsed(session.pane.terminal)
          if (!session.disposed && session.transport.getPtyId() === restorePtyId) {
            const { shownImageEscape } = session
            const signals =
              discardedSignals && `${LEAVE_SEQUENCE}${discardedSignals}${shownImageEscape.tail}`
            // The drain writes the cut string, unless the restore was given up.
            const isGivenUp = session.hiddenRestore.generation !== restoreGeneration
            const output = signals + (isGivenUp ? shownImageEscape.takeCutString() : '')
            if (output) {
              session.writePtyOutputToXterm(output, true)
            }
          }
          if (session.deps.isVisibleRef.current) {
            presentPaneViewport(session.pane)
            recordTerminalFreezeBreadcrumb('stale-pixel-restore-present', {
              paneId: session.pane.id
            })
          }
        },
        {
          shouldRestore: () =>
            scrollRestore.valid &&
            !session.disposed &&
            session.transport.getPtyId() === scrollRestore.ptyId &&
            session.hiddenRestore.generation === scrollRestore.generation,
          afterRestore: async () => {
            const isCurrentRestore = (): boolean =>
              scrollRestore.valid &&
              !session.disposed &&
              session.transport.getPtyId() === scrollRestore.ptyId &&
              session.hiddenRestore.generation === scrollRestore.generation
            if (!isCurrentRestore() || newerImageSeq !== undefined) {
              return
            }
            const currentPtyId = session.transport.getPtyId()
            if (!currentPtyId) {
              return
            }
            if (getFitOverrideForPty(currentPtyId)) {
              safeFit(session.pane)
              if (skippedAltFrame && !isRemoteRuntimePtyId(currentPtyId)) {
                window.api.pty.signal(currentPtyId, 'SIGWINCH')
              }
              return
            }
            const fit = safeFitAndThen(
              session.pane,
              'hidden-snapshot-pty-resize',
              () => {
                if (!isCurrentRestore() || session.transport.getPtyId() !== currentPtyId) {
                  return
                }
                const replayChangedDimensions = hasSnapshotDimensions
                  ? session.pane.terminal.cols !== snapshot.cols ||
                    session.pane.terminal.rows !== snapshot.rows
                  : session.pane.terminal.cols !== colsBeforeReplay ||
                    session.pane.terminal.rows !== rowsBeforeReplay
                if (skippedAltFrame && !replayChangedDimensions) {
                  // Why: the fit landed back on the capture grid, so no SIGWINCH repaints the skipped frame; the model still holds it.
                  const restoreWasInFlight = session.hiddenRestore.inFlight !== null
                  session.markHiddenOutputRestoreNeeded()
                  if (restoreWasInFlight) {
                    session.hiddenRestore.requireFreshSnapshot()
                  }
                  return
                }
                if (replayChangedDimensions && session.isRendererPtyResizeAuthoritative()) {
                  session.transport.resize(session.pane.terminal.cols, session.pane.terminal.rows)
                  if (!isRemoteRuntimePtyId(currentPtyId)) {
                    // Why: redundant SIGWINCH makes alt-screen TUIs rebuild their scroll viewport to the top on tab return.
                    window.api.pty.signal(currentPtyId, 'SIGWINCH')
                  }
                }
              },
              {
                shouldContinue: isCurrentRestore,
                retryIfUnmeasurable: true,
                // Carry the final-grid resize through reveal so SIGWINCH can repaint a skipped frame.
                deferIfHidden: true
              }
            )
            session.pendingHiddenSnapshotFit = fit
            try {
              await fit.completion
            } finally {
              if (session.pendingHiddenSnapshotFit === fit) {
                session.pendingHiddenSnapshotFit = null
              }
            }
            if (isCurrentRestore()) {
              session.scheduleReattachIdleAgentCursorReset()
            }
          }
        }
      )
    } finally {
      if (session.hiddenOutputSnapshotScrollRestore === scrollRestore) {
        session.hiddenOutputSnapshotScrollRestore = null
      }
    }
    return newerImageSeq
  }
}
