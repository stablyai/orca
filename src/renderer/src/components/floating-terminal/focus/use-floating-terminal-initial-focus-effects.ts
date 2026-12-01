import { useEffect } from 'react'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { reportFloatingFocus } from './floating-terminal-focus-reporting'
import type { FloatingWorkspaceChromeModel } from '../workspace/use-floating-workspace-chrome-model'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'
import { suppressFloatingWorkspaceRevealFocus } from '../workspace/floating-workspace-activity-reveal'

type FloatingTerminalInitialFocusInput = Pick<
  FloatingWorkspaceChromeModel,
  'activeTerminalId' | 'hasVisibleFloatingTabs'
> &
  Pick<FloatingTerminalPanelLocalState, 'panelRef'> & { open: boolean }

export function useFloatingTerminalInitialFocusEffects({
  activeTerminalId,
  hasVisibleFloatingTabs,
  panelRef,
  open
}: FloatingTerminalInitialFocusInput): void {
  useEffect(() => {
    if (!open || !activeTerminalId || suppressFloatingWorkspaceRevealFocus(activeTerminalId)) {
      return
    }
    focusTerminalTabSurface(activeTerminalId, null, {
      onImeRefocusSkipped: (active) => reportFloatingFocus(active),
      shouldFocus: () => !suppressFloatingWorkspaceRevealFocus(activeTerminalId),
      refreshImeContext: true
    })
  }, [activeTerminalId, open])

  useEffect(() => {
    if (!open || hasVisibleFloatingTabs || suppressFloatingWorkspaceRevealFocus()) {
      return
    }
    panelRef.current?.focus({ preventScroll: true })
  }, [hasVisibleFloatingTabs, open, panelRef])
}
