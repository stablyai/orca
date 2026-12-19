import { useEffect, useRef } from 'react'
import { isMenuTerminalSelection } from '@/components/terminal-pane/input/focus/terminal-menu-selection'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { reportFloatingFocus } from './floating-terminal-focus-reporting'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'

type FloatingTerminalInitialFocusInput = {
  activeTerminalId: string | null
  hasVisibleFloatingTabs: boolean
} & Pick<FloatingTerminalPanelLocalState, 'panelRef'> & { open: boolean }

export function useFloatingTerminalInitialFocusEffects({
  activeTerminalId,
  hasVisibleFloatingTabs,
  panelRef,
  open
}: FloatingTerminalInitialFocusInput): void {
  const wasOpen = useRef(false)
  useEffect(() => {
    const opening = open && !wasOpen.current
    wasOpen.current = open
    if (!open || !activeTerminalId || (!opening && isMenuTerminalSelection(activeTerminalId))) {
      return
    }
    focusTerminalTabSurface(activeTerminalId, null, {
      // A split's "+" or pane menu focuses its group before its portaled content takes keyboard focus.
      shouldFocus: () =>
        !document.body.hasAttribute('data-tab-create-menu-open') &&
        !document.activeElement?.closest(
          '[data-pane-actions-menu-trigger][data-state="open"],[data-contextual-tour-target="tab-create-menu"],[data-slot="dropdown-menu-content"]'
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
