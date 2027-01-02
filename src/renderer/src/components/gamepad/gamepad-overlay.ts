import type { GamepadTerminal } from './gamepad-terminal-input'

export const ESCAPE_HOLD_MS = 600
/** Long enough for the wheel to finish leaving; input does not wait for it. */
const LEAVE_MS = 260

/** `terminal` is where it will be typed, and `box` is that pane's place on screen. */
export type OverlayTarget = { terminal: GamepadTerminal; box: DOMRect }

type OpenOverlay = OverlayTarget &
  (
    | { kind: 'choosing'; slot: number | null }
    /** Chosen but not sent: A sends it, B drops it. */
    | { kind: 'loaded'; slot: number }
    | { kind: 'hold-escape' }
  )

export type GamepadOverlay =
  | OpenOverlay
  | (OverlayTarget & { kind: 'sent' | 'dismissed'; slot: number | null })

/** What the buttons act on now, apart from what is still fading from the screen. */
export function createGamepadOverlay(render: (overlay: GamepadOverlay | null) => void) {
  let open: OpenOverlay | null = null
  let leavesAt: number | null = null
  return {
    open: () => open,
    show: (next: OpenOverlay): void => {
      open = next
      leavesAt = null
      render(next)
    },
    close: (kind: 'sent' | 'dismissed', now: number): void => {
      if (!open) {
        return
      }
      if (open.kind === 'hold-escape') {
        render(null)
      } else {
        render({ kind, slot: open.slot, terminal: open.terminal, box: open.box })
        leavesAt = now + LEAVE_MS
      }
      open = null
    },
    /** Takes away what has finished leaving. */
    tick: (now: number): void => {
      if (leavesAt !== null && now >= leavesAt) {
        leavesAt = null
        render(null)
      }
    }
  }
}
