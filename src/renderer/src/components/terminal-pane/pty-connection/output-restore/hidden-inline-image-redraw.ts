/** Snapshots carry no images, so only the program can draw the ones it printed while hidden. */
import { useAppStore } from '@/store/index'
import { resolveTerminalInlineImagesEnabled } from '../../../../../../shared/terminal/images/terminal-inline-images-settings'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

/** Main forgets the images once a snapshot is acked, so a pane hidden again meanwhile must keep its restore owed. */
export function mustRestoreAgainForInlineImages(session: ConnectPanePtySession): boolean {
  return (
    session.hiddenInlineImageRedrawPtyId !== null &&
    session.hiddenInlineImageRedrawPtyId === session.hiddenOutputRestorePtyId &&
    !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
  )
}

export function requestInlineImageRedraw(session: ConnectPanePtySession, ptyId: string): void {
  if (
    session.hiddenInlineImageRedrawPtyId !== ptyId ||
    // The flood repaint replays another snapshot over a redraw; its restore asks instead.
    session.hiddenOutputRestoreFloodRepaintTimer !== null ||
    session.cancelHiddenOutputRestoreFloodRepaintPark !== null
  ) {
    return
  }
  session.hiddenInlineImageRedrawPtyId = null
  if (resolveTerminalInlineImagesEnabled(useAppStore.getState().settings?.terminalInlineImages)) {
    session.requestRemoteProgramRedraw('restore-inline-images')
  }
}
