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

function changedSelection(state: AppState, previous: AppState, groupTabId: GroupTabId): boolean {
  const { activeWorktreeId: workspace } = state
  if (
    workspace !== previous.activeWorktreeId ||
    state.activeWorkspaceExecutionHostId !== previous.activeWorkspaceExecutionHostId ||
    state.activeView !== previous.activeView
  ) {
    return true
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
  // A mirror can supply the first visible tab. Only a new local focus visit competes with the link.
  return (
    active?.lastFocusedAt !== undefined &&
    active.lastFocusedAt !==
      previous.unifiedTabsByWorktree[workspace]?.find((tab) => tab.id === active.id)?.lastFocusedAt
  )
}

/** Restore opens tabs and can drop a deleted workspace. Only going to another place is the user's. */
function isRestoreSelection(state: AppState, previous: AppState): boolean {
  return (
    !(state.workspaceSessionReady && state.terminalStartupRestorationReady) &&
    state.activeView === previous.activeView &&
    (state.activeWorktreeId === null || state.activeWorktreeId === previous.activeWorktreeId)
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
    if (
      options?.ignoreAutomaticSelection &&
      (isAutomaticWorkspaceOpen() || isRestoreSelection(state, previous))
    ) {
      return
    }
    if (!navigating && changedSelection(state, previous, groupTabId)) {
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
