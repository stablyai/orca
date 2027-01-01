import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import {
  botThreadPaneHoverIsFocusing,
  cancelPendingBotThreadOpen
} from './bot-thread-open-lifecycle'

export type BotThreadNavigate = <T>(action: () => T) => T

type GroupTabId = (
  groups: AppState['groupsByWorktree'][string] | undefined,
  groupId: string | undefined
) => string | null | undefined

function changedSelection(
  state: AppState,
  previous: AppState,
  groupTabId: GroupTabId,
  restoring: boolean
): boolean {
  const { activeWorktreeId: workspace } = state
  if (
    workspace !== previous.activeWorktreeId ||
    state.activeWorkspaceExecutionHostId !== previous.activeWorkspaceExecutionHostId ||
    state.activeView !== previous.activeView
  ) {
    // Restoring can drop a deleted workspace, but selecting another view or host is navigation.
    return !(restoring && workspace === null && state.activeView === previous.activeView)
  }
  if (
    !workspace ||
    state.activeView !== 'terminal' ||
    (state.groupsByWorktree[workspace] === previous.groupsByWorktree[workspace] &&
      state.activeGroupIdByWorktree[workspace] === previous.activeGroupIdByWorktree[workspace])
  ) {
    return false
  }
  const previousGroup = previous.activeGroupIdByWorktree[workspace]
  const currentGroup = state.activeGroupIdByWorktree[workspace]
  const groups = state.groupsByWorktree[workspace]
  const previousGroups = previous.groupsByWorktree[workspace]
  // Hover bubbles through the same split focus handler as an explicit selection.
  if (
    previousGroup &&
    currentGroup &&
    previousGroup !== currentGroup &&
    groups === previousGroups
  ) {
    return !botThreadPaneHoverIsFocusing()
  }
  const previousId = groupTabId(previousGroups, previousGroup)
  const currentId = groupTabId(groups, currentGroup)
  if (!currentId || (currentId === previousId && currentGroup === previousGroup)) {
    return false
  }
  const active = state.unifiedTabsByWorktree[workspace]?.find((tab) => tab.id === currentId)
  const prior = previous.unifiedTabsByWorktree[workspace]?.find((tab) => tab.id === currentId)
  // Restore can create tabs. A new focus visit to an existing tab is still a selection.
  return (
    active?.lastFocusedAt !== undefined &&
    (!restoring || prior !== undefined) &&
    active.lastFocusedAt !== prior?.lastFocusedAt
  )
}

export async function withBotThreadOpenNavigation(
  signal: AbortSignal,
  open: (navigate: BotThreadNavigate) => Promise<void>,
  options?: { ignoreAutomaticSelection?: boolean }
): Promise<void> {
  let navigating = false
  // Not the listener's `previous`: a write made inside another write's delivery would be seen twice.
  let seen = useAppStore.getState()
  let groupIndex = 0
  const groupTabId: GroupTabId = (groups, groupId) => {
    if (!groups || !groupId) {
      return
    }
    // Reordering tabs in another group keeps the selected group's position.
    if (groups[groupIndex]?.id !== groupId) {
      groupIndex = groups.findIndex((group) => group.id === groupId)
    }
    return groups[groupIndex]?.activeTabId
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    const previous = seen
    seen = state
    // Orca chose this workspace while the window loads; the user went nowhere.
    if (options?.ignoreAutomaticSelection && isAutomaticWorkspaceOpen()) {
      return
    }
    const restoring =
      options?.ignoreAutomaticSelection === true &&
      !(state.workspaceSessionReady && state.terminalStartupRestorationReady)
    if (!navigating && changedSelection(state, previous, groupTabId, restoring)) {
      cancelPendingBotThreadOpen()
    }
  })
  signal.addEventListener('abort', unsubscribe, { once: true })
  try {
    await open((action) => {
      navigating = true
      try {
        return action()
      } finally {
        navigating = false
      }
    })
  } finally {
    unsubscribe()
    signal.removeEventListener('abort', unsubscribe)
  }
}
