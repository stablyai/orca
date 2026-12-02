import type { PanePtyBinding } from '../pty-connection/pane-pty-binding'

type ProgramRedrawBinding = Partial<Pick<PanePtyBinding, 'requestProgramRedraw'>>

export const SCROLLBACK_CLEAR_REDRAW_REASON = 'scrollback-clear'
// Why cols: Pi pads its frame to the PTY height, so a rows nudge shows its input box one row high until the restore.
// Why veil: the narrower frame still shifts Pi's right-aligned footer a cell left, so keep it off screen.
export const SCROLLBACK_CLEAR_REDRAW_OPTIONS = { axis: 'cols', veil: true } as const

/**
 * Gent: a stock Orca host clears its buffer without a repaint, so an inline TUI like Pi stays blank
 * after Cmd+K on a remote pane. Once the host clear settles, borrow one column so the program gets
 * SIGWINCH and redraws. Skip it when the pane moved to another PTY or binding in the meantime.
 */
export function redrawProgramAfterHostClear({
  paneId,
  ptyId,
  paneTransportsRef,
  panePtyBindingsRef
}: {
  paneId: number
  ptyId: string
  paneTransportsRef: { readonly current: Map<number, { getPtyId: () => string | null }> }
  panePtyBindingsRef: { readonly current: Map<number, unknown> }
}): () => void {
  const binding = panePtyBindingsRef.current.get(paneId)
  return () => {
    if (panePtyBindingsRef.current.get(paneId) !== binding) {
      return
    }
    if (paneTransportsRef.current.get(paneId)?.getPtyId() !== ptyId) {
      return
    }
    ;(binding as ProgramRedrawBinding | undefined)?.requestProgramRedraw?.(
      SCROLLBACK_CLEAR_REDRAW_REASON,
      SCROLLBACK_CLEAR_REDRAW_OPTIONS
    )
  }
}
