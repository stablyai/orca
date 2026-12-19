import { EmptyPanelMenuFocus, useEmptyPanelMenuFocus } from './focus/empty-panel-menu-focus'
import { renderFloatingTerminalPanelSurface } from './FloatingTerminalPanelSurface'
import type { FloatingTerminalPanelProps } from './state/floating-terminal-panel-types'
import { useFloatingTerminalPanelController } from './use-floating-terminal-panel-controller'
import {
  useBrowserGuestPaintRetention,
  useWorktreeBrowserPageIds
} from '../browser-pane/host-guest/retention/browser-guest-paint-retention'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { useTranslate } from '../../i18n/use-translate'

export function FloatingTerminalPanel(props: FloatingTerminalPanelProps): React.JSX.Element {
  const t = useTranslate()
  const surface = useFloatingTerminalPanelController(props)
  // An open panel is already visible; subscribe to guest paint retention only while closed.
  const needsGuestPaint = useBrowserGuestPaintRetention(
    useWorktreeBrowserPageIds(FLOATING_TERMINAL_WORKTREE_ID, !props.open)
  )
  const owner = useEmptyPanelMenuFocus(props.open)
  return (
    <EmptyPanelMenuFocus value={surface.surface.kind === 'empty' ? owner : null}>
      {renderFloatingTerminalPanelSurface(surface, t, needsGuestPaint)}
    </EmptyPanelMenuFocus>
  )
}
