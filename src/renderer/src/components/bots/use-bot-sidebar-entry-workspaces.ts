import { useMemo } from 'react'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { isActiveSidebarWorkspace } from '../../../../shared/sidebar-list/selection/active-workspace'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import {
  selectIsSleepingWorktree,
  WORKTREE_SLEEP_FIELDS
} from '@/components/sidebar/workspace-actions/sleep/use-worktree-sleep-state'
import { useBotWorkspaceOrder } from './use-bot-workspace-order'
import { useBotWorkerWorkspaces } from './use-bot-worker-statuses'
import { lineHoldsActive } from './bot-window-shortcut-targets'

type SleepingStateInput = Parameters<typeof selectIsSleepingWorktree>[0]

const activeFields = [
  'activeView',
  'activeWorkspaceKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId'
] as const
type ActiveFields = Pick<AppState, (typeof activeFields)[number]>

// The keyed store preserves the picked snapshot across repeated reads of the same fields.
function oncePerSnapshot<S extends object, T>(read: (s: S) => T): (s: S) => T {
  let previous: S | undefined
  let value: T
  return (s) => {
    if (previous !== s) {
      value = read(s)
      previous = s
    }
    return value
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

function createSleepingIdsSelector(
  ordered: readonly Worktree[],
  activeLine: Worktree | undefined,
  ownershipIndex: ReturnType<typeof useWindowOwnershipIndex>,
  homeExecutionHostId: FolderWorkspace['executionHostId']
): (s: SleepingStateInput) => string {
  return oncePerSnapshot((s: SleepingStateInput) => {
    let result = ''
    for (const worktree of ordered) {
      if (
        worktree !== activeLine &&
        getSidebarWorkspaceMarkerWindowKey(
          worktree.id,
          worktree.hostId ?? homeExecutionHostId,
          ownershipIndex
        ) === null &&
        selectIsSleepingWorktree(s, worktree.id)
      ) {
        result = result ? `${result}\n${worktree.id}` : worktree.id
      }
    }
    return result
  })
}

/** Worker workspaces for one bot's sidebar entry, ordered and filtered by sleeping-worker visibility. */
export function useBotSidebarEntryWorkspaces(
  bot: Bot,
  home: FolderWorkspace,
  ignoreSleepingWorkers = false
): {
  ordered: Worktree[]
  workspaces: Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  activeLine: Worktree | undefined
} {
  const { childWorktrees, lineageChildrenByParentIdentity } = useBotWorkerWorkspaces(bot, home)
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
  const selectSleepingIds = useMemo(
    () =>
      checkSleep
        ? createSleepingIdsSelector(ordered, activeLine, ownershipIndex, home.executionHostId)
        : () => '',
    [checkSleep, ordered, activeLine, ownershipIndex, home.executionHostId]
  )
  const sleepingIds = useAppStoreFieldsWhen(
    checkSleep,
    WORKTREE_SLEEP_FIELDS,
    selectSleepingIds,
    ''
  )
  const workspaces = useMemo(() => {
    if (!sleepingIds) {
      return ordered
    }
    const sleeping = new Set(sleepingIds.split('\n'))
    return ordered.filter((worktree) => !sleeping.has(worktree.id))
  }, [ordered, sleepingIds])
  return { ordered, workspaces, lineageChildrenByParentIdentity, activeLine }
}
