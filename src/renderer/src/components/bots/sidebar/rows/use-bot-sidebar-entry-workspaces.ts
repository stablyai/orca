import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import {
  useAppStoreFieldsWhen,
  useAppStoreKey,
  useAppStoreKeyWhen
} from '@/store/use-app-store-keys'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import type { Bot } from '../../../../../../shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  findActiveBotWorkerLine,
  resolveActiveSidebarWorkspace
} from '#shared/sidebar-list/selection/bot-sidebar-active-state'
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
import { useBotWorkspaceOrder } from '../../workspaces/use-bot-workspace-order'
import { useBotWorkerWorkspaces } from '../../work/use-bot-worker-statuses'

type SleepingStateInput = Parameters<typeof selectIsSleepingWorktree>[0]

const activeWorktreeFields = ['activeView', 'activeWorkspaceKey', 'activeWorktreeId'] as const
type ActiveWorktreeFields = Pick<AppState, (typeof activeWorktreeFields)[number]>

const activeHostLookupFields = [
  'worktreesByRepo',
  'folderWorkspaces',
  'repos',
  'projectGroups',
  'detectedWorktreesByRepo',
  'floatingWorkspacePath'
] as const
type ActiveHostLookupFields = Pick<AppState, (typeof activeHostLookupFields)[number]>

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

function selectActiveSidebarWorktreeId(s: ActiveWorktreeFields): string | null {
  if (s.activeView === 'tasks' || s.activeView === 'activity') {
    return null
  }
  return getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
}

function selectActiveExecutionHostId(
  hostId: AppState['activeWorkspaceExecutionHostId']
): ExecutionHostId | null {
  return hostId ?? null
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
  activeWorkerIsWindowMarker: boolean
} {
  const { childWorktrees, lineageChildrenByParentIdentity } = useBotWorkerWorkspaces(bot, home)
  const ordered = useBotWorkspaceOrder(childWorktrees)
  const hasWorkers = ordered.length > 0
  const activeWorktreeId = useAppStoreFieldsWhen(
    hasWorkers,
    activeWorktreeFields,
    selectActiveSidebarWorktreeId,
    null
  )
  const explicitActiveHostId = useAppStoreKeyWhen(
    hasWorkers,
    'activeWorkspaceExecutionHostId',
    selectActiveExecutionHostId,
    null
  )
  // Resolve the active record's host only when the selection omitted an execution host id.
  const selectFallbackHostId = useMemo(
    () =>
      oncePerSnapshot((s: ActiveHostLookupFields) =>
        activeWorktreeId ? (findKnownWorktreeById(s, activeWorktreeId)?.hostId ?? null) : null
      ),
    [activeWorktreeId]
  )
  const fallbackActiveHostId = useAppStoreFieldsWhen(
    hasWorkers && activeWorktreeId !== null && explicitActiveHostId === null,
    activeHostLookupFields,
    selectFallbackHostId,
    null
  )
  const activeWorkspace = useMemo(
    () =>
      resolveActiveSidebarWorkspace(
        activeWorktreeId,
        explicitActiveHostId,
        () => fallbackActiveHostId
      ),
    [activeWorktreeId, explicitActiveHostId, fallbackActiveHostId]
  )
  // Keep the line containing the active workspace visible, including a nested active child.
  const activeLine = useMemo(
    () => findActiveBotWorkerLine(ordered, lineageChildrenByParentIdentity, activeWorkspace),
    [ordered, lineageChildrenByParentIdentity, activeWorkspace]
  )
  const hideSleeping = useAppStoreKey(
    'botSidebarView',
    (botSidebarView) => !ignoreSleepingWorkers && botSidebarView.hideSleepingWorkers
  )
  const ownershipIndex = useWindowOwnershipIndex()
  const activeWorkerIsWindowMarker =
    activeLine !== undefined &&
    activeWorkspace.worktreeId !== null &&
    getSidebarWorkspaceMarkerWindowKey(
      activeWorkspace.worktreeId,
      activeWorkspace.hostId ?? activeLine.hostId ?? home.executionHostId,
      ownershipIndex
    ) !== null
  const checkSleep = hideSleeping && hasWorkers
  const selectVisible = useMemo(
    () => createVisibleSelector(ordered, activeLine, ownershipIndex, home.executionHostId),
    [ordered, activeLine, ownershipIndex, home.executionHostId]
  )
  const workspaces = useAppStoreFieldsWhen(
    checkSleep,
    WORKTREE_SLEEP_FIELDS,
    selectVisible,
    ordered
  )
  return {
    ordered,
    workspaces,
    lineageChildrenByParentIdentity,
    activeLine,
    activeWorkerIsWindowMarker
  }
}
