import {
  POST_REPLAY_REATTACH_RESET,
  POST_REPLAY_RUNNING_STREAM_RESET,
  RELEASE_SYNCHRONIZED_OUTPUT
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import {
  flushTerminalOutput,
  waitForTerminalOutputParsed
} from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { readPendingXtermWrites } from '@/lib/pane-manager/terminal-output/xterm-pending-writes'
import {
  safeFit,
  safeFitAndThen,
  type SafeFitContinuationHandle
} from '@/lib/pane-manager/terminal-fit/pane-fit'
import { getFitOverrideForPty } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'

import {
  buildFoldedImageReplayWrites,
  resolvePositiveTerminalDimensions
} from '../../snapshots/terminal-snapshot-replay-paint'

import { restoredSnapshotPaintsPrintableContent } from '../../snapshots/restored-snapshot-coverage'
import { CURSOR_SHOW_SEQUENCE } from '../../../../../../shared/terminal/protocol/escape/terminal-cursor-restore'
import {
  TERMINAL_FOCUS_IN_SEQUENCE,
  FOCUS_REPORTING_DISABLE_SEQUENCE
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-focus-reports'
import {
  parsedViewportShowsParkedCursorAgentScreen,
  terminalHasFocusReportingEnabled,
  terminalOwnsDomFocus
} from '../reattach/cursor-agent-reattach-screen'
import { resizePaneForReplay } from '../reattach/reattach-grid-fit'

import { paneShowsPty } from '../lifecycle/pane-shows-pty'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSnapshotReplay, PaneSessionBase } from '../pane-session-field-groups'

// A stuck parser could not paint the image either; the pane goes on after this.
const MAX_BACKLOG_PARSE_MS = 1_000

export type ReplayDataDrain = {
  pendingReattachFit: SafeFitContinuationHandle | null
  suppressStructuralReplayPtyResize: boolean
  sendFocusedReattachFocusInAfterReplay: (
    expectedPtyId?: string | null,
    expectedStreamGeneration?: number
  ) => void
  scheduleReplayDataDrain: () => void
}

export type ReplayDataDrainSession = PaneSessionBase &
  PaneSnapshotReplay &
  ReplayDataDrain &
  Pick<
    ConnectPanePtySession,
    | 'handledExitPtyId'
    | 'hiddenRestore'
    | 'hiddenRestoreQueue'
    | 'transportStreamGeneration'
    | 'reattachReplayPayloadSignalGeneration'
    | 'reattachReplayImageTitle'
    | 'hasLiveAgentReattachStatusOrTitleSignal'
    | 'reattachReplayPayloadHasCursorAgentSignal'
    | 'pendingReplayData'
    | 'replayPayloadGeneration'
    | 'writeReplayDataAsync'
    | 'rememberReattachPayloadAgentSignal'
    | 'chooseReattachReplayReset'
    | 'createReattachGridPush'
    | 'reattachDeferral'
    | 'replayWriteQueue'
    | 'restoredSnapshot'
  >

export function bindReplayDataDrain(session: ReplayDataDrainSession): void {
  session.sendFocusedReattachFocusInAfterReplay = (
    expectedPtyId: string | null = session.transport.getPtyId(),
    expectedStreamGeneration = session.transportStreamGeneration
  ): void => {
    const scheduledGeneration = session.reattachReplayPayloadSignalGeneration
    const imageTitle: string | undefined = session.reattachReplayImageTitle
    void waitForTerminalOutputParsed(session.pane.terminal).then(() => {
      const currentPtyId = session.transport.getPtyId()
      if (
        session.disposed ||
        expectedStreamGeneration !== session.transportStreamGeneration ||
        currentPtyId !== expectedPtyId
      ) {
        return
      }
      // Only the newest replay’s post-parse callback may judge its viewport.
      if (scheduledGeneration !== session.reattachReplayPayloadSignalGeneration) {
        return
      }
      // Dead replay screens can remain above shell prompts; require parsed parked-cursor screen or corroborating status/title before retaining agent focus behavior.
      if (
        !session.hasLiveAgentReattachStatusOrTitleSignal(imageTitle) &&
        session.reattachReplayPayloadHasCursorAgentSignal &&
        parsedViewportShowsParkedCursorAgentScreen(session.pane.terminal) === false
      ) {
        session.reattachReplayPayloadHasCursorAgentSignal = false
        // Plain shells never restore cursors hidden by a dead agent’s replay.
        session.writeReplayData(`${CURSOR_SHOW_SEQUENCE}${FOCUS_REPORTING_DISABLE_SEQUENCE}`)
        return
      }
      // The host sent ESC[O on detach, and xterm's ESC[I for the replayed ?1004h was dropped as replay input; only live-owner resets keep ?1004h.
      if (
        terminalOwnsDomFocus(session.pane.terminal) &&
        terminalHasFocusReportingEnabled(session.pane.terminal)
      ) {
        session.transport.sendInput(TERMINAL_FOCUS_IN_SEQUENCE, 'query-reply')
      }
    })
  }

  session.pendingReplayData = null
  session.replayPayloadGeneration = 0
  let replayDrainQueued = false
  // The stream of the last image; its next image is a repaint, and nothing died in between.
  let lastImageGeneration: number | null = null
  // Fit destination geometry after the whole source-grid replay transaction parses.
  let replayedAtSourceGrid = false
  const drainReplayDataQueue = async (
    expectedPtyId: string | null,
    expectedStreamGeneration: number
  ): Promise<boolean> => {
    let appliedCurrentPayload = false
    while (session.pendingReplayData !== null) {
      if (
        session.pendingReplayData.ptyId !== expectedPtyId ||
        session.pendingReplayData.streamGeneration !== expectedStreamGeneration
      ) {
        return false
      }
      if (
        !paneShowsPty(session, expectedPtyId) ||
        session.transportStreamGeneration !== expectedStreamGeneration
      ) {
        session.pendingReplayData = null
        return false
      }
      const payload = session.pendingReplayData
      const {
        data,
        pendingEscapeTailAnsi,
        alternateScreen,
        terminalOwner,
        lastTitle,
        snapshotCols,
        snapshotRows,
        carriesNormalBuffer,
        carriesHistory
      } = payload
      session.pendingReplayData = null
      const isRepaint =
        terminalOwner !== 'shell' && lastImageGeneration === payload.streamGeneration
      lastImageGeneration = payload.snapshotSeq === undefined ? null : payload.streamGeneration
      const isCurrentPayload = (): boolean =>
        !session.disposed &&
        payload.generation === session.replayPayloadGeneration &&
        payload.streamGeneration === session.transportStreamGeneration &&
        paneShowsPty(session, payload.ptyId)
      if (!isCurrentPayload()) {
        continue
      }
      // Only what the pane shows later counts. An image that proves nothing, such as a blank one, also undoes an earlier proof.
      const shownSeq = restoredSnapshotPaintsPrintableContent({ data })
        ? payload.snapshotSeq
        : undefined
      session.settleCoveredOutput(shownSeq, {
        isPaint: true,
        arrivedSeq: payload.arrivedSeq,
        image: payload.generation
      })
      // Replay may overlap painted output; clear before source-grid resize to avoid reflowing history that replay immediately discards.
      let replayPayload = data
      if (carriesNormalBuffer) {
        // Wait for queued alt-screen transitions before choosing replay’s target buffer.
        await waitForTerminalOutputParsed(session.pane.terminal)
        if (!isCurrentPayload()) {
          continue
        }
        const image = buildFoldedImageReplayWrites(
          data,
          session.isPaneOnAlternateScreen(),
          carriesHistory === true
        )
        replayPayload = image.payload
        await session.writeReplayDataAsync(image.preamble)
      } else {
        // Reconnect can sever DEC 2026 mid-frame; clear-screen does not release its latch, leaving replay invisible until timeout.
        await session.writeReplayDataAsync(`${RELEASE_SYNCHRONIZED_OUTPUT}\x1b[2J\x1b[3J\x1b[H`)
      }
      if (!isCurrentPayload()) {
        continue
      }
      // Replay wraps/cursor moves require host geometry; wrong-grid clipping can persist forever on idle TUIs.
      const sourceGrid = resolvePositiveTerminalDimensions(snapshotCols, snapshotRows)
      if (sourceGrid && resizePaneForReplay(session, sourceGrid.cols, sourceGrid.rows)) {
        replayedAtSourceGrid = true
      }
      // Authoritative empty clearing frames must also retire prior agent-screen evidence.
      session.rememberReattachPayloadAgentSignal(data, lastTitle)
      // Re-arm Kitty from application replay using set semantics so repeated windows cannot grow its stack.
      session.applySnapshotKittyKeyboardModes(data, payload)
      await session.writeReplayDataAsync(replayPayload)
      if (!isCurrentPayload()) {
        continue
      }
      const reset = session.chooseReattachReplayReset(
        data,
        false,
        alternateScreen,
        terminalOwner,
        lastTitle
      )
      await session.writeReplayEpilogue(
        isRepaint && reset === POST_REPLAY_REATTACH_RESET
          ? POST_REPLAY_RUNNING_STREAM_RESET
          : reset,
        session.writeReplayDataAsync
      )
      if (!isCurrentPayload()) {
        continue
      }
      session.sendFocusedReattachFocusInAfterReplay(payload.ptyId, payload.streamGeneration)
      // Write dangling escapes last, after reset ESCs, so live tails complete them instead of printing literally; guard cancellation (#7329).
      const escapeTail = session.unwrittenOutput.notePainted(
        payload.snapshotSeq,
        pendingEscapeTailAnsi
      )
      if (escapeTail) {
        await session.writeReplayDataAsync(escapeTail)
      }
      if (!isCurrentPayload()) {
        continue
      }
      session.hiddenRestore.notePaintedImage(shownSeq, payload.restoreRequest)
      session.reattachDeferral.setCovered(shownSeq, payload.generation)
      session.hiddenRestoreQueue.setCovered(shownSeq, payload.generation)
      session.restoredSnapshot.continueAtPushedImage(payload.ptyId, shownSeq, pendingEscapeTailAnsi)
      appliedCurrentPayload = true
    }
    return appliedCurrentPayload
  }
  // Share reattach fitting so source-grid replay restores and pushes destination geometry before live output.
  const fitAfterSourceGridReplay = async (
    scheduledPtyId: string | null,
    scheduledStreamGeneration: number
  ): Promise<void> => {
    if (!replayedAtSourceGrid) {
      return
    }
    replayedAtSourceGrid = false
    if (
      session.disposed ||
      !scheduledPtyId ||
      !paneShowsPty(session, scheduledPtyId) ||
      session.transportStreamGeneration !== scheduledStreamGeneration
    ) {
      return
    }
    if (session.transport.getPtyId() === null || getFitOverrideForPty(scheduledPtyId)) {
      // Leave source replay geometry locally without changing the mobile-owned PTY grid.
      safeFit(session.pane)
      return
    }
    const gridPush = session.createReattachGridPush(scheduledStreamGeneration, scheduledPtyId)
    const fit = safeFitAndThen(session.pane, 'replay-source-grid-fit', gridPush.continuation, {
      shouldContinue: gridPush.shouldContinue,
      retryIfUnmeasurable: true,
      // Preserve deferred destination fitting through reveal so hidden panes cannot strand host replay geometry.
      deferIfHidden: true
    })
    session.pendingReattachFit = fit
    try {
      await fit.completion
    } finally {
      if (session.pendingReattachFit === fit) {
        session.pendingReattachFit = null
      }
    }
  }

  session.scheduleReplayDataDrain = (): void => {
    if (session.disposed) {
      // A disposed coordinator skips the drain, so this payload would keep requeuing itself.
      session.pendingReplayData = null
      return
    }
    if (replayDrainQueued) {
      return
    }
    const scheduledPtyId = session.pendingReplayData?.ptyId ?? null
    replayDrainQueued = true
    // Skipped transactions never run afterRestore; clear their pending fit flag before a later unrelated drain.
    replayedAtSourceGrid = false
    // Hold newer live bytes until clear/replay/reset parse so replay cannot erase them.
    const scheduledStreamGeneration =
      session.pendingReplayData?.streamGeneration ?? session.transportStreamGeneration
    session.reattachDeferral.begin(scheduledStreamGeneration)
    let replayCompleted = false
    session.replayWriteQueue = session.replayWriteQueue
      .catch(() => undefined)
      .then(() =>
        session.structuralReplayCoordinator.run(
          async () => {
            replayCompleted = await drainReplayDataQueue(scheduledPtyId, scheduledStreamGeneration)
          },
          {
            // Up to 2 MB can still wait for the parser; it should scroll by, not stay behind a frozen frame.
            beforeHold: async () => {
              flushTerminalOutput(session.pane.terminal)
              if (readPendingXtermWrites(session.pane.terminal).length > 0) {
                await waitForTerminalOutputParsed(session.pane.terminal, MAX_BACKLOG_PARSE_MS)
              }
            },
            shouldRestore: () =>
              !session.disposed &&
              paneShowsPty(session, scheduledPtyId) &&
              session.transportStreamGeneration === scheduledStreamGeneration,
            afterRestore: () => fitAfterSourceGridReplay(scheduledPtyId, scheduledStreamGeneration)
          }
        )
      )
      .then(() => {
        replayCompleted &&= !session.disposed && paneShowsPty(session, scheduledPtyId)
      })
      .finally(() => {
        replayDrainQueued = false
        if (session.pendingReplayData !== null) {
          // Retain callback-time PTY identity so later rebind cannot retag stale bytes.
          session.scheduleReplayDataDrain()
        }
        session.reattachDeferral.finish(replayCompleted, scheduledStreamGeneration)
      })
  }
}
