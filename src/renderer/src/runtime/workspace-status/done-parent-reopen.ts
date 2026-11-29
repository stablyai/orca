import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { buildRowsByHostIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-records'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectWorkspaceStatusesForHost } from '@/store/workspaces/status/host-workspace-status-columns'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { workspaceKeyOfRow } from '../../../../shared/worktree/lineage/lineage-row-identity'
import { projectGroupIdFromRepoId } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { ancestorStatusAfterChildWorkStarts } from '../../../../shared/workspace/status/workspace-status-child-work'

// A child record older than this was not opened just now (a restart or a host reconnect lists it again).
const NEW_CHILD_WINDOW_MS = 5 * 60_000

type ChildWork = {
  /** Children already seen, so a newly listed one is told apart from a restart's listing. */
  known: Set<string> | null
  working: Set<string>
  /** Ancestors with a reopen write in flight, so status churn does not repeat it. */
  pending: Set<string>
}

function lineageCreatedAt(state: AppState, child: Worktree): number | undefined {
  return (
    state.worktreeLineageById[child.id]?.createdAt ??
    state.workspaceLineageByChildKey[workspaceKeyOfRow(child)]?.createdAt
  )
}

function reopenDoneAncestors(
  state: AppState,
  childIdentity: string,
  parentOf: ReadonlyMap<string, Worktree>,
  pending: Set<string>
): void {
  const seen = new Set<string>([childIdentity])
  let parent = parentOf.get(childIdentity)
  while (parent) {
    const identity = getWorktreeHostIdentity(parent)
    if (seen.has(identity)) {
      return
    }
    seen.add(identity)
    const next = projectGroupIdFromRepoId(parent.repoId)
      ? null
      : ancestorStatusAfterChildWorkStarts(parent, selectWorkspaceStatusesForHost(state, parent))
    if (next && !pending.has(identity)) {
      pending.add(identity)
      // The same write a manual move makes, so persistence and paired clients see an ordinary change.
      void state
        .updateWorktreeMeta(
          parent.id,
          { workspaceStatus: next },
          { executionHostId: parent.hostId ?? 'local' }
        )
        .finally(() => pending.delete(identity))
    }
    parent = parentOf.get(identity)
  }
}

function onLineageOrAgentChange(state: AppState, work: ChildWork): void {
  const childrenByParent = selectSidebarChildrenByParentIdentity(state, readRuntimeStatuses())
  if (childrenByParent.size === 0) {
    work.known ??= new Set()
    work.working.clear()
    return
  }
  const rows = buildRowsByHostIdentity(state.worktreesByRepo, state.folderWorkspaces)
  const parentOf = new Map<string, Worktree>()
  const children: Worktree[] = []
  for (const [parentIdentity, list] of childrenByParent) {
    const parent = rows.get(parentIdentity)
    for (const child of list) {
      children.push(child)
      if (parent) {
        parentOf.set(getWorktreeHostIdentity(child), parent)
      }
    }
  }
  const now = Date.now()
  const firstPass = work.known === null
  const known = work.known ?? new Set<string>()
  const working = new Set<string>()
  for (const child of children) {
    const identity = getWorktreeHostIdentity(child)
    const isWorking = state.agentStatusByPaneKey.projection.summary(child.id).hasLiveWorking
    if (isWorking) {
      working.add(identity)
    }
    const createdAt = lineageCreatedAt(state, child)
    const justOpened =
      !firstPass &&
      !known.has(identity) &&
      createdAt !== undefined &&
      now - createdAt < NEW_CHILD_WINDOW_MS
    known.add(identity)
    // Rising edges only: a parent the user moves to Done while a child works stays there.
    if (justOpened || (isWorking && !work.working.has(identity))) {
      reopenDoneAncestors(state, identity, parentOf, work.pending)
    }
  }
  work.known = known
  work.working = working
}

let following = false

/** Work starting in a child (a new child opened from it, or its agent starting) moves a Done
 * ancestor back to In progress, so the family is listed together instead of split across lanes. */
export function followDoneParentReopen(): void {
  if (following) {
    return
  }
  following = true
  const work: ChildWork = { known: null, working: new Set(), pending: new Set() }
  useAppStore.subscribe((state, previous) => {
    if (
      state.agentStatusByPaneKey !== previous.agentStatusByPaneKey ||
      state.worktreeLineageById !== previous.worktreeLineageById ||
      state.workspaceLineageByChildKey !== previous.workspaceLineageByChildKey ||
      state.crossStoreLineageByStoreKey !== previous.crossStoreLineageByStoreKey ||
      state.worktreesByRepo !== previous.worktreesByRepo
    ) {
      onLineageOrAgentChange(state, work)
    }
  })
}
