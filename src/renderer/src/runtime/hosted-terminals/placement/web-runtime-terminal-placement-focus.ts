import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { trackMenuTerminalSelection } from '@/components/terminal-pane/input/focus/terminal-menu-selection'
import { useAppStore } from '@/store/index'

export function focusCreatedTerminalIfActive(
  worktreeId: string,
  tab: Tab,
  autoFocus: boolean | undefined,
  groupId = tab.groupId
): void {
  if (autoFocus === false) {
    trackMenuTerminalSelection(worktreeId, tab.entityId)
    return
  }
  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') {
    return
  }
  const shouldFocus = (): boolean => {
    const latest = useAppStore.getState()
    return (
      latest.activeWorktreeId === worktreeId &&
      latest.activeGroupIdByWorktree[worktreeId] === groupId &&
      selectActiveTabForWorktree(latest, worktreeId)?.id === tab.id
    )
  }
  if (shouldFocus()) {
    focusTerminalTabSurface(tab.entityId, undefined, { shouldFocus })
  }
}
