import { waitForTerminalReplayWritesParsed } from '@/lib/pane-manager/terminal-replay/replay-guard'
import {
  POST_REPLAY_MODE_RESET,
  RESET_GRAPHIC_RENDITION,
  RELEASE_SYNCHRONIZED_OUTPUT
} from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { PtyConnectResult } from '../../pty-transport/pty-transport-types'
import { resolvePositiveTerminalDimensions } from '../../snapshots/terminal-snapshot-replay-paint'
import { mainStartsPane } from '../spawn/main-starts-pane'
import {
  applyTerminalLaunchResult,
  captureTerminalLaunchContext
} from '../startup/terminal-launch-result-policy'
import { ackPaintedColdRestore } from './painted-cold-restore-ack'
import { readColdRestoreDestinationRows } from './reattach-grid-fit'
import { dropRepeatedScrollback, readHistoryRows } from './repeated-scrollback'
import type { ReattachPayloadContext } from './reattach-payload-context'
import type { ReattachPayloadSession } from './reattach-payload-session'

/** Paints saved history above a fresh shell and resumes the agent. Resolves false once the payload is stale. */
export async function paintColdRestore(
  session: ReattachPayloadSession,
  ctx: ReattachPayloadContext,
  result: PtyConnectResult,
  coldRestore: NonNullable<PtyConnectResult['coldRestore']>
): Promise<boolean> {
  const destinationRows = readColdRestoreDestinationRows(session.pane)
  // Why: shrinking first would promote clipped stale viewport rows into scrollback, beyond the reach of a later viewport-only clear.
  session.writeReplayData(`${RELEASE_SYNCHRONIZED_OUTPUT}${RESET_GRAPHIC_RENDITION}\x1b[2J\x1b[H`)
  await waitForTerminalReplayWritesParsed(session.pane.terminal)
  if (!ctx.isCurrentReattachPayload()) {
    return false
  }
  const coldRestoreDimensions = resolvePositiveTerminalDimensions(
    coldRestore.cols,
    coldRestore.rows
  )
  // A pane that outlived its terminal kept its scrollback; a new one has none to compare.
  const historyRows =
    session.pane.terminal.buffer.normal.baseY > 0
      ? await readHistoryRows(coldRestore.scrollback, {
          cols: coldRestoreDimensions?.cols ?? session.pane.terminal.cols,
          rows: coldRestoreDimensions?.rows ?? session.pane.terminal.rows,
          scrollback: session.pane.terminal.options.scrollback
        })
      : []
  if (!ctx.isCurrentReattachPayload()) {
    return false
  }
  if (
    coldRestoreDimensions &&
    (session.pane.terminal.cols !== coldRestoreDimensions.cols ||
      session.pane.terminal.rows !== coldRestoreDimensions.rows)
  ) {
    // Why: recovered ANSI cursor positions belong to the checkpoint's grid; keep this layout-only resize from reaching the fresh PTY.
    session.suppressStructuralReplayPtyResize = true
    try {
      session.pane.terminal.resize(coldRestoreDimensions.cols, coldRestoreDimensions.rows)
    } finally {
      session.suppressStructuralReplayPtyResize = false
    }
  }
  dropRepeatedScrollback(session.pane.terminal, historyRows)
  // Guard raw replay queries from auto-replying into the fresh shell (replay-guard.ts).
  session.writeReplayData(`${RESET_GRAPHIC_RENDITION}${coldRestore.scrollback}`)
  const preparedResume = applyColdRestoreResume(session, ctx, result)
  // Why: cold-restore spawned a fresh shell; reset mode bytes a crashed TUI (e.g. Claude's \e[?1004h) left in scrollback that no live TUI now consumes.
  session.writeInputModeGround(POST_REPLAY_MODE_RESET)
  const shellPosition = coldRestore.shellPositionAnsi
  if (shellPosition !== undefined) {
    session.writeReplayData(shellPosition)
  } else {
    // ConPTY needs a blank viewport even when the destination fit is taller.
    session.writeFreshShellViewport(Math.max(destinationRows, session.pane.terminal.rows))
  }
  ackPaintedColdRestore(session, ctx.ptyId)
  if (preparedResume && !ctx.coldRestoreStartup) {
    session.schedulePendingStartupCommandDelivery()
  }
  return true
}

/** Returns whether an agent resume was prepared for the fresh shell. */
function applyColdRestoreResume(
  session: ReattachPayloadSession,
  ctx: ReattachPayloadContext,
  result: PtyConnectResult
): boolean {
  // An existing owner permits history replay, not another saved continuation.
  let resumeUnavailable = Boolean(result.agentResumeUnavailable)
  let preparedStartup =
    mainStartsPane(session) ||
    result.isReattach === true ||
    result.agentResumeRefused ||
    resumeUnavailable
      ? null
      : (ctx.coldRestoreStartup ?? session.buildColdRestoreAgentResumeStartup())
  if (preparedStartup && !ctx.coldRestoreStartup) {
    const rejected = applyTerminalLaunchResult(
      session,
      result,
      captureTerminalLaunchContext(session, preparedStartup),
      'candidate'
    )
    if (rejected) {
      resumeUnavailable = true
      preparedStartup = null
    }
  }
  const didPrepareResume =
    result.isReattach !== true && session.applyColdRestoreAgentResumeStartup(preparedStartup)
  if (resumeUnavailable) {
    // Dropped resume argv starts a new session; the restored banner must not claim the old session returned.
    session.showSessionRestoredBanner('resume-unavailable')
  } else if (didPrepareResume && preparedStartup?.hasSleepingRecord) {
    session.showSessionRestoredBanner()
  }
  if (didPrepareResume) {
    session.keepResumeRecordAfterColdRestoreSpawn(preparedStartup)
  }
  return didPrepareResume
}
