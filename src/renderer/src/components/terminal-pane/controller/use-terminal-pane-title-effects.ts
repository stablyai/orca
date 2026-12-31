import { useRestoredBannerTitleSpace } from '../session-restore/use-restored-banner-title-space'
import { usePaneTitleOverlayGeometry } from '../titles/use-pane-title-overlay-geometry'
import { useRestoredBannerPanePruning } from '../session-restore/use-restored-banner-pane-pruning'
import { useTerminalShutdownBufferCapture } from '../snapshots/use-terminal-shutdown-buffer-capture'
import { usePaneTitleRenameBlurIntent } from '../titles/use-pane-title-rename-blur-intent'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneTitleEffects(
  groups: Pick<
    TerminalPaneGroups,
    | 'tabSurface'
    | 'paneHost'
    | 'expansion'
    | 'titles'
    | 'rename'
    | 'layoutWrites'
    | 'storeActions'
    | 'launch'
    | 'restoredBanner'
    | 'mount'
  >
): void {
  useRestoredBannerTitleSpace(groups)
  usePaneTitleOverlayGeometry(groups)
  useRestoredBannerPanePruning(groups)
  useTerminalShutdownBufferCapture(groups)
  usePaneTitleRenameBlurIntent(groups)
}
