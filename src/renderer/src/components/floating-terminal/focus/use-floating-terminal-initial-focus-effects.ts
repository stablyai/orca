import { useEffect } from 'react'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { reportFloatingFocus } from './floating-terminal-focus-reporting'
import type { FloatingWorkspaceChromeModel } from '../workspace/use-floating-workspace-chrome-model'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'
import {
  activitySurfaceRevealGeneration,
  getActivitySurfaceReveal
} from '@/lib/workspace/activation/activity-surface-reveal'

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
    if (!open || !activeTerminalId || getActivitySurfaceReveal('floating')) {
      return
    }
    const generation = activitySurfaceRevealGeneration('floating')
    focusTerminalTabSurface(activeTerminalId, null, {
      onImeRefocusSkipped: (active) => reportFloatingFocus(active),
      shouldFocus: () => generation === activitySurfaceRevealGeneration('floating'),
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
