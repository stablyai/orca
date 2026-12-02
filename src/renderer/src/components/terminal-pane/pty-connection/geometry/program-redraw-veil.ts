/**
 * Gent: hide a pane's drawn cells while its program redraws at a borrowed size, so the frame drawn
 * one column narrower (Pi's right-aligned footer and box edge shift left a cell) never reaches the
 * screen. Only `.xterm-screen` goes transparent: the input textarea keeps focus and keystrokes.
 */

// Reveal once output has been quiet this long after the full-size restore.
export const PROGRAM_REDRAW_VEIL_QUIET_MS = 100
// Reveal anyway when the restore draws nothing (a shell ignores SIGWINCH).
export const PROGRAM_REDRAW_VEIL_RESTORE_MAX_MS = 800
// Never keep the screen hidden longer than this, whatever happens to the nudge.
export const PROGRAM_REDRAW_VEIL_SAFETY_MS = 4_000

type VeilTerminal = {
  element?: HTMLElement | null
  onWriteParsed?: (listener: () => void) => { dispose: () => void }
}

export type ProgramRedrawVeil = {
  /** afterOutput: wait for the restore's redraw to land; otherwise reveal now. */
  lift: (afterOutput: boolean) => void
}

const NO_VEIL: ProgramRedrawVeil = { lift: () => {} }

export function veilProgramRedraw(terminal: VeilTerminal): ProgramRedrawVeil {
  const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen')
  if (!screen) {
    return NO_VEIL
  }
  const priorOpacity = screen.style.opacity
  screen.style.opacity = '0'
  let revealed = false
  let quietTimer: ReturnType<typeof setTimeout> | null = null
  let maxTimer: ReturnType<typeof setTimeout> | null = null
  let parsed: { dispose: () => void } | null = null
  const reveal = (): void => {
    if (revealed) {
      return
    }
    revealed = true
    clearTimeout(safetyTimer)
    if (quietTimer !== null) {
      clearTimeout(quietTimer)
    }
    if (maxTimer !== null) {
      clearTimeout(maxTimer)
    }
    parsed?.dispose()
    screen.style.opacity = priorOpacity
  }
  const safetyTimer = setTimeout(reveal, PROGRAM_REDRAW_VEIL_SAFETY_MS)
  return {
    lift(afterOutput) {
      if (revealed || parsed !== null || maxTimer !== null) {
        return
      }
      if (!afterOutput || typeof terminal.onWriteParsed !== 'function') {
        reveal()
        return
      }
      maxTimer = setTimeout(reveal, PROGRAM_REDRAW_VEIL_RESTORE_MAX_MS)
      parsed = terminal.onWriteParsed(() => {
        if (quietTimer !== null) {
          clearTimeout(quietTimer)
        }
        quietTimer = setTimeout(reveal, PROGRAM_REDRAW_VEIL_QUIET_MS)
      })
    }
  }
}
