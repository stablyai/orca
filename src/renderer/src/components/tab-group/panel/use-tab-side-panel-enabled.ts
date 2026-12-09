import { useMediaQuery } from '@/hooks/use-media-query'
import { useAppStore } from '@/store'
import { TAB_STRIP_PLACEMENT } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

const TAB_SIDE_PANEL_UNSUPPORTED_QUERY = '(pointer: coarse), (max-width: 767px)'

/** Why the query: phones lack the width, and the panel's resize handle only responds to a mouse. */
export function useTabSidePanelEnabled(worktreeId: string): boolean {
  const placement = useAppStore((state) => state.settings?.tabStripPlacement)
  const unsupported = useMediaQuery(TAB_SIDE_PANEL_UNSUPPORTED_QUERY)
  // The floating panel is too small to give up a column to its tabs.
  return (
    worktreeId !== FLOATING_TERMINAL_WORKTREE_ID &&
    placement === TAB_STRIP_PLACEMENT.rightPanel &&
    !unsupported
  )
}
