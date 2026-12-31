import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../../shared/bot-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { isActiveSidebarWorkspace } from '../../../../../../shared/sidebar-list/selection/active-workspace'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import {
  selectIsSleepingWorktree,
  WORKTREE_SLEEP_FIELDS
} from '@/lib/workspace/sleep/use-worktree-sleep-state'
import { filterBotWorkspacesExcludingGroupSessions } from '#shared/bots/sidebar/bot-group-workers'
import { useBotWorkspaceOrder } from '../../workspaces/use-bot-workspace-order'
import { useBotWorkerWorkspaces } from '../../work/use-bot-worker-statuses'
import { lineHoldsActive } from '../../hosts/bot-window-shortcut-targets'

type SleepingStateInput = Parameters<typeof selectIsSleepingWorktree>[0]

const activeFields = [
  'activeView',
  'activeWorkspaceKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId'
] as const
type ActiveFields = Pick<AppState, (typeof activeFields)[number]>

// Share repeated reads without holding the picked maps after a subscription pauses.
function oncePerSnapshot<S extends object, T>(read: (s: S) => T): (s: S) => T {
  const cache = new WeakMap<S, T>()
  return (s) => {
    if (!cache.has(s)) {
      cache.set(s, read(s))
    }
    return cache.get(s)!
  }
}

function createActiveLineSelector(
  ordered: readonly Worktree[],
  children: ReadonlyMap<string, Worktree[]>
): (s: ActiveFields) => Worktree | undefined {
  return oncePerSnapshot((s: ActiveFields) => {
    if (s.activeView === 'tasks' || s.activeView === 'activity') {
      return undefined
    }
    const worktreeId = getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
    if (!worktreeId) {
      return undefined
    }
    const active = { worktreeId, hostId: s.activeWorkspaceExecutionHostId ?? null }
    return ordered.find(
      (worktree) =>
        isActiveSidebarWorkspace(worktree, active) || lineHoldsActive(worktree, children, active)
    )
  })
}

function createVisibleSelector(
  ordered: Worktree[],
  activeLine: Worktree | undefined,
  ownershipIndex: ReturnType<typeof useWindowOwnershipIndex>,
  homeExecutionHostId: FolderWorkspace['executionHostId']
): (s: SleepingStateInput) => Worktree[] {
  let last = ordered
  return oncePerSnapshot((s: SleepingStateInput) => {
    const visible = ordered.filter(
      (worktree) =>
        worktree === activeLine ||
        getSidebarWorkspaceMarkerWindowKey(
          worktree.id,
          worktree.hostId ?? homeExecutionHostId,
          ownershipIndex
        ) !== null ||
        !selectIsSleepingWorktree(s, worktree.id)
    )
    if (visible.length === ordered.length) {
      last = ordered
    } else if (!shallow(last, visible)) {
      last = visible
    }
    return last
  })
}

/** Shared Smart-order, active-line, and sleeping-worker visibility pipeline for bot and group entries. */
export function useOrderedVisibleBotWorkspaces(
  childWorktrees: readonly Worktree[],
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>,
  homeExecutionHostId: FolderWorkspace['executionHostId'],
  ignoreSleepingWorkers = false
): {
  ordered: Worktree[]
  workspaces: Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  activeLine: Worktree | undefined
} {
  const ordered = useBotWorkspaceOrder(childWorktrees)
  // Keep the line containing the active workspace visible, including a nested active child.
  const selectActiveLine = useMemo(
    () => createActiveLineSelector(ordered, lineageChildrenByParentIdentity),
    [ordered, lineageChildrenByParentIdentity]
  )
  const activeLine = useAppStoreFieldsWhen(
    ordered.length > 0,
    activeFields,
    selectActiveLine,
    undefined
  )
  const hideSleeping = useAppStoreKey(
    'botSidebarView',
    (botSidebarView) => !ignoreSleepingWorkers && botSidebarView.hideSleepingWorkers
  )
  const ownershipIndex = useWindowOwnershipIndex()
  const checkSleep = hideSleeping && ordered.length > 0
  const selectVisible = useMemo(
    () => createVisibleSelector(ordered, activeLine, ownershipIndex, homeExecutionHostId),
    [ordered, activeLine, ownershipIndex, homeExecutionHostId]
  )
  const workspaces = useAppStoreFieldsWhen(
    checkSleep,
    WORKTREE_SLEEP_FIELDS,
    selectVisible,
    ordered
  )
  return { ordered, workspaces, lineageChildrenByParentIdentity, activeLine }
}

/** Worker workspaces for one bot's sidebar entry, ordered and filtered by sleeping-worker visibility. */
export function useBotSidebarEntryWorkspaces(
  bot: Bot,
  home: FolderWorkspace,
  ignoreSleepingWorkers = false,
  excludedGroupSessions?: ReadonlySet<string>
): {
  ordered: Worktree[]
  workspaces: Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  activeLine: Worktree | undefined
} {
  const { childWorktrees, lineageChildrenByParentIdentity } = useBotWorkerWorkspaces(bot, home)
  const ownWorktrees = useMemo(
    () =>
      excludedGroupSessions?.size
        ? filterBotWorkspacesExcludingGroupSessions(childWorktrees, excludedGroupSessions)
        : childWorktrees,
    [childWorktrees, excludedGroupSessions]
  )
  return useOrderedVisibleBotWorkspaces(
    ownWorktrees,
    lineageChildrenByParentIdentity,
    home.executionHostId,
    ignoreSleepingWorkers
  )
}
