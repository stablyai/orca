import {
  createTabGroupBodyStateSelector,
  type TabGroupBodyState
} from '@/components/tab-group/TabGroupPanel'
import type { AppState } from '@/store/types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

const NO_FOCUSED_TAB: Partial<TabGroupBodyState> = {}

export function createFloatingTerminalPanelFocusSelector() {
  const selectBody = createTabGroupBodyStateSelector()
  return (state: AppState, open: boolean, focusedGroupId: string | undefined) =>
    open && focusedGroupId
      ? selectBody(state, FLOATING_TERMINAL_WORKTREE_ID, focusedGroupId)
      : NO_FOCUSED_TAB
}
