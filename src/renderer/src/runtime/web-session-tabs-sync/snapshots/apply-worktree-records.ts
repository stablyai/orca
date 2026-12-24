import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { applyBrowserRecordUpdates } from './apply-browser-records'
import { withWorktreeEntry } from './state-equality-core'
import { withWorktreeTabEntry } from './presentation-record-drafts'
import { sameGroups, sameUnifiedTabs } from './state-equality-files'
import { sameBrowserTabs as sameBrowserWorkspaces, sameTerminalTabs } from './state-equality-tabs'

type WorktreeRecordContext = ReturnType<typeof applyBrowserRecordUpdates>

export function applyWorktreeRecordUpdates(context: WorktreeRecordContext) {
  const {
    state,
    batchContext,
    worktreeId,
    hostRetiredTerminals,
    nextTerminalTabs,
    nextBrowserTabs,
    nextUnifiedTabs,
    nextGroups,
    clientOwnedPlacement,
    adoptsInitialHostGroups,
    retainedUnifiedTabs,
    mirroredUnifiedTabs,
    mirroredTerminalIds,
    nextTabBarOrder
  } = context

  const sameTerminalTabsWithRetirement = (
    previous: readonly TerminalTab[] | undefined,
    next: readonly TerminalTab[] | null
  ): boolean =>
    !(
      previous === undefined &&
      next !== null &&
      next.length === 0 &&
      hostRetiredTerminals !== null
    ) && sameTerminalTabs(previous, next)

  const nextTabsByWorktree = withWorktreeTabEntry(
    state,
    'tabsByWorktree',
    worktreeId,
    nextTerminalTabs,
    sameTerminalTabsWithRetirement,
    batchContext
  )
  const nextBrowserTabsByWorktree = withWorktreeEntry(
    state,
    'browserTabsByWorktree',
    worktreeId,
    nextBrowserTabs,
    sameBrowserWorkspaces,
    batchContext
  )

  // Group membership is the source of truth for client placement and initial host adoption.
  const placedUnifiedTabs = (() => {
    const groups = clientOwnedPlacement?.groups ?? (adoptsInitialHostGroups ? nextGroups : null)
    if (!groups || !nextUnifiedTabs) {
      return nextUnifiedTabs
    }
    const groupIdByTabId = new Map(
      groups.flatMap((group) => group.tabOrder.map((tabId) => [tabId, group.id] as const))
    )
    let changed = false
    const placed = nextUnifiedTabs.map((tab) => {
      const groupId = groupIdByTabId.get(tab.id)
      if (!groupId || groupId === tab.groupId) {
        return tab
      }
      changed = true
      return { ...tab, groupId }
    })
    return changed ? placed : nextUnifiedTabs
  })()
  const nextUnifiedTabsByWorktree = withWorktreeTabEntry(
    state,
    'unifiedTabsByWorktree',
    worktreeId,
    placedUnifiedTabs,
    sameUnifiedTabs,
    batchContext
  )
  const nextGroupsByWorktree = withWorktreeTabEntry(
    state,
    'groupsByWorktree',
    worktreeId,
    nextGroups,
    sameGroups,
    batchContext
  )

  return {
    ...context,
    nextTabsByWorktree,
    nextBrowserTabsByWorktree,
    placedUnifiedTabs,
    nextUnifiedTabsByWorktree,
    nextGroupsByWorktree,
    mirroredTerminalIds,
    retainedUnifiedTabs,
    mirroredUnifiedTabs,
    nextTabBarOrder
  }
}
