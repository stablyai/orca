import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  TERMINAL_VIEWPORT_MIN_COLS,
  TERMINAL_VIEWPORT_MIN_ROWS,
  clampTerminalViewport
} from '../../../../../../shared/terminal/viewport/terminal-viewport'
import { onOverrideChange } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { recordTerminalFreezeBreadcrumb } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'
import { redactPtyIdForDiagnostics } from '../../../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { veilProgramRedraw, type ProgramRedrawVeil } from './program-redraw-veil'

// Wait after host-confirmed short grid before restoring height so Node TUIs observe two distinct SIGWINCH sizes.
export const REMOTE_PROGRAM_REDRAW_RESTORE_MS = 250
// Why: hosts that predate desktop fit answers never confirm; put the row back anyway.
export const REMOTE_PROGRAM_REDRAW_ACK_TIMEOUT_MS = 2_000

/**
 * Gent: which side of the grid to borrow. TUIs that pad their frame to the screen height (Pi) draw one
 * line short during a rows nudge, so their input box jumps up a row until the restore; a cols nudge
 * keeps it on the same rows at the cost of rewrapping scrollback, which is harmless right after a clear.
 */
export type RemoteProgramRedrawOptions = {
  axis?: 'rows' | 'cols'
  /** Gent: hide the pane's cells until the full-size redraw lands, so the borrowed-size frame never shows. */
  veil?: boolean
}

/** When no host image exists, nudge idle differential TUIs to repaint instead of retaining a stale frame or the loss banner until manual resize (#26887). */
export function bindRemoteProgramRedraw(session: ConnectPanePtySession): void {
  session.remoteProgramRedrawRestore = null

  session.remoteProgramRedrawPtyId = null

  session.requestRemoteProgramRedraw = function (
    reason: string,
    options?: RemoteProgramRedrawOptions
  ): void {
    const ptyId = session.transport.getPtyId()
    if (session.remoteProgramRedrawRestore !== null && session.remoteProgramRedrawPtyId !== ptyId) {
      // Why: a nudge for a swapped-out PTY must not hold off the new one's redraw.
      session.remoteProgramRedrawRestore()
    }
    if (
      session.disposed ||
      !ptyId ||
      session.remoteProgramRedrawRestore !== null ||
      // Recovery replays only the last deferred grid; claiming mid-recovery would skip the short size and its repaint.
      !session.transport.isConnected() ||
      // Hidden panes cannot claim geometry, and a mobile/desktop owner’s repaint already covers this viewer.
      !session.isRendererPtyResizeAuthoritative() ||
      session.shouldSuppressDesktopPtyResize()
    ) {
      return
    }
    const { cols, rows } = session.pane.terminal
    if (cols < 1 || rows < 1) {
      return
    }
    // Nudge rows to avoid scrollback rewrap; use clamped host height so minimum-size panes request two distinct grids.
    const host = clampTerminalViewport(cols, rows)
    const nudgeCols = options?.axis === 'cols'
    const nudge = nudgeCols
      ? {
          cols: host.cols > TERMINAL_VIEWPORT_MIN_COLS ? host.cols - 1 : host.cols + 1,
          rows
        }
      : {
          cols,
          rows: host.rows > TERMINAL_VIEWPORT_MIN_ROWS ? host.rows - 1 : host.rows + 1
        }
    let restoreTimer: ReturnType<typeof setTimeout> | null = null
    let veil: ProgramRedrawVeil | null = null
    const finish = (): void => {
      veil?.lift(false)
      veil = null
      unsubscribe()
      clearTimeout(ackTimer)
      if (restoreTimer !== null) {
        clearTimeout(restoreTimer)
      }
      session.remoteProgramRedrawRestore = null
    }
    const restore = (): void => {
      const restoreVeil = veil
      veil = null
      finish()
      // Restore the borrowed row even after hiding unless another viewer took ownership meanwhile.
      if (session.transport.getPtyId() !== ptyId || session.shouldSuppressDesktopPtyResize()) {
        restoreVeil?.lift(false)
        return
      }
      const restored = session.transport.resize(
        session.pane.terminal.cols,
        session.pane.terminal.rows,
        { claim: true }
      )
      restoreVeil?.lift(restored !== false)
    }
    const scheduleRestore = (): void => {
      if (restoreTimer === null) {
        clearTimeout(ackTimer)
        restoreTimer = setTimeout(restore, REMOTE_PROGRAM_REDRAW_RESTORE_MS)
      }
    }
    const unsubscribe = onOverrideChange((event) => {
      if (event.ptyId !== ptyId) {
        return
      }
      if (event.mode !== 'desktop-fit') {
        // Another viewer took the size after this claim; its layout repaints the program.
        finish()
      } else if (nudgeCols ? event.cols === nudge.cols : event.rows === nudge.rows) {
        scheduleRestore()
      }
    })
    const ackTimer = setTimeout(scheduleRestore, REMOTE_PROGRAM_REDRAW_ACK_TIMEOUT_MS)
    session.remoteProgramRedrawRestore = restore
    session.remoteProgramRedrawPtyId = ptyId
    if (options?.veil) {
      veil = veilProgramRedraw(session.pane.terminal)
    }
    if (!session.transport.resize(nudge.cols, nudge.rows, { claim: true })) {
      finish()
      return
    }
    if (!isRemoteRuntimePtyId(ptyId)) {
      // Local main never confirms a desktop fit; IPC order alone keeps the two sizes distinct.
      scheduleRestore()
    }
    recordTerminalFreezeBreadcrumb('remote-program-redraw', {
      id: redactPtyIdForDiagnostics(ptyId),
      reason,
      axis: nudgeCols ? 'cols' : 'rows'
    })
  }

  // Why flush rather than cancel: an unmount mid-nudge would otherwise strand the PTY a row off.
  session.flushRemoteProgramRedraw = function (): void {
    session.remoteProgramRedrawRestore?.()
  }
}
