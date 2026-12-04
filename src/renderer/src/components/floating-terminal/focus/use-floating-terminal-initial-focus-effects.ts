import { useEffect } from 'react'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { reportFloatingFocus } from './floating-terminal-focus-reporting'
import type { FloatingWorkspaceChromeModel } from '../workspace/use-floating-workspace-chrome-model'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'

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
    if (!open || !activeTerminalId) {
      return
    }
    focusTerminalTabSurface(activeTerminalId, null, {
      // A pane menu can focus its group before its portaled content takes keyboard focus.
      shouldFocus: () =>
        !document.activeElement?.closest(
          '[data-pane-actions-menu-trigger][data-state="open"],[data-slot="dropdown-menu-content"]'
        ),
      onImeRefocusSkipped: (active) => reportFloatingFocus(active),
      refreshImeContext: true
    })
  }, [activeTerminalId, open])

  useEffect(() => {
    if (!open || hasVisibleFloatingTabs) {
      return
    }
    panelRef.current?.focus({ preventScroll: true })
  }, [hasVisibleFloatingTabs, open, panelRef])
}
