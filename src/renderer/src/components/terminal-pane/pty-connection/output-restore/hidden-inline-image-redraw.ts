/** Snapshots carry no images, so only the program can draw the ones it printed while hidden. */
import { useAppStore } from '@/store/index'
import { resolveTerminalInlineImagesEnabled } from '../../../../../../shared/terminal/images/terminal-inline-images-settings'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

type InlineImageRedrawSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'hiddenDropEpisodes' | 'restoreFlood' | 'requestRemoteProgramRedraw'>

/** Main forgets the images once a snapshot is acked, so a pane hidden again meanwhile must keep its restore owed. */
export function mustRestoreAgainForInlineImages(session: InlineImageRedrawSession): boolean {
  return (
    session.hiddenDropEpisodes.lostInlineImages &&
    !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
  )
}

export function requestInlineImageRedraw(session: InlineImageRedrawSession): void {
  const { repaintPending, waitsForLastOutput } = session.restoreFlood
  if (
    !session.hiddenDropEpisodes.lostInlineImages ||
    // The flood repaint replays another snapshot over a redraw; its restore asks instead.
    (repaintPending && !waitsForLastOutput)
  ) {
    return
  }
  // A repaint that waits for quiet wipes this redraw later, so its restore must ask again.
  if (!waitsForLastOutput) {
    session.hiddenDropEpisodes.forgetLostInlineImages()
  }
  if (resolveTerminalInlineImagesEnabled(useAppStore.getState().settings?.terminalInlineImages)) {
    session.requestRemoteProgramRedraw('restore-inline-images')
  }
}
