import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { buildRowsByHostIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-records'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectWorkspaceStatusesForHost } from '@/store/workspaces/status/host-workspace-status-columns'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeWithInlineLineage } from '../../../../shared/worktree/lineage/workspace-lineage-graph'
import { workspaceKeyOfRow } from '../../../../shared/worktree/lineage/lineage-row-identity'
import { lineageStoreKeyOfRow } from '../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import { isCrossStoreWorkspaceLineage } from '../../../../shared/worktree/lineage/cross-store-lineage-records'
import { projectGroupIdFromRepoId } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { ancestorStatusAfterChildWorkStarts } from '../../../../shared/workspace/status/workspace-status-child-work'

// A child record older than this was not opened just now (a restart or a host reconnect lists it again).
const NEW_CHILD_WINDOW_MS = 5 * 60_000
// A paired host stamps the record with its own clock.
const HOST_CLOCK_SLACK_MS = 60_000

type ChildWork = {
  /** Children already listed, with the instance listed; another instance at the same id was recreated. */
  known: Map<string, string | undefined>
  /** Hosts whose catalog was listed in the previous pass: a host listed for the first time
   * (startup, a reconnect) is a snapshot of existing work, not a start, so it only sets the baseline. */
  baselineHosts: Set<string>
  working: Set<string>
  /** When this window started watching; only children created after it count as opened here. */
  startedAt: number
  /** Ancestors with a reopen write in flight, so status churn does not repeat it. */
  pending: Set<string>
}

/** The child's own record: its store's cross-store record first, then its own inline record, then
 * the raw-id records, which only one host owns, so they are read only while no other host lists the
 * same id. */
function lineageCreatedAt(state: AppState, child: Worktree, uniqueId: boolean): number | undefined {
  const storeKey = lineageStoreKeyOfRow(child)
  const crossStore =
    storeKey === undefined
      ? undefined
      : state.crossStoreLineageByStoreKey[storeKey]?.[workspaceKeyOfRow(child)]
  if (isCrossStoreWorkspaceLineage(crossStore)) {
    return crossStore.createdAt
  }
  // The row's own inline record, checked against its instance, as the sidebar nests it.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolved rows may carry an inline lineage the Worktree type omits; it is only read.
  const inline = (child as WorktreeWithInlineLineage).lineage
  if (inline && inline.worktreeInstanceId === child.instanceId) {
    return inline.createdAt
  }
  if (!uniqueId) {
    return undefined
  }
  return (
    state.workspaceLineageByChildKey[workspaceKeyOfRow(child)]?.createdAt ??
    state.worktreeLineageById[child.id]?.createdAt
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

function collectChildren(
  state: AppState,
  childrenByParent: ReadonlyMap<string, readonly Worktree[]>
): {
  children: Worktree[]
  parentOf: Map<string, Worktree>
  idCount: Map<string, number>
  listedHosts: Set<string>
} {
  const rows = buildRowsByHostIdentity(selectWorktreesByRepo(state), selectFolderWorkspaces(state))
  const idCount = new Map<string, number>()
  const listedHosts = new Set<string>()
  for (const row of rows.values()) {
    idCount.set(row.id, (idCount.get(row.id) ?? 0) + 1)
    listedHosts.add(row.hostId ?? 'local')
  }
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
  return { children, parentOf, idCount, listedHosts }
}

function onLineageOrAgentChange(state: AppState, work: ChildWork, seedOnly: boolean): void {
  const childrenByParent = selectSidebarChildrenByParentIdentity(state, readRuntimeStatuses())
  const { children, parentOf, idCount, listedHosts } = collectChildren(state, childrenByParent)
  const now = Date.now()
  const working = new Set<string>()
  for (const child of children) {
    const identity = getWorktreeHostIdentity(child)
    const host = child.hostId ?? 'local'
    // Activity is keyed by raw id: the edge is tracked on the raw reading, so a same-id row leaving
    // is no start, but only a unique id may trigger, since a same-id copy could be the one working.
    const rawWorking = state.agentStatusByPaneKey.projection.summary(child.id).hasLiveWorking
    if (rawWorking) {
      working.add(identity)
    }
    // A row listed before its instance loaded matches any instance: filling it in is no new child.
    const knownInstance = work.known.get(identity)
    const wasKnown =
      work.known.has(identity) &&
      (knownInstance === undefined ||
        child.instanceId === undefined ||
        knownInstance === child.instanceId)
    work.known.set(identity, child.instanceId ?? knownInstance)
    if (seedOnly || !work.baselineHosts.has(host)) {
      continue
    }
    const createdAt = lineageCreatedAt(state, child, idCount.get(child.id) === 1)
    // Created after this window started watching (with slack for another host's clock): a child
    // that a later listing stage reveals is older than that.
    const justOpened =
      !wasKnown &&
      createdAt !== undefined &&
      createdAt >= work.startedAt - HOST_CLOCK_SLACK_MS &&
      now - createdAt < NEW_CHILD_WINDOW_MS
    // Rising edges only: a parent the user moves to Done while a child works stays there.
    const startedWorking =
      wasKnown && rawWorking && !work.working.has(identity) && idCount.get(child.id) === 1
    if (justOpened || startedWorking) {
      reopenDoneAncestors(state, identity, parentOf, work.pending)
    }
  }
  // Baseline per host catalog, children or not; a host that drops out (disconnect) sets a new
  // baseline when it is listed again.
  work.baselineHosts = listedHosts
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
  const work: ChildWork = {
    known: new Map(),
    startedAt: Date.now(),
    baselineHosts: new Set(),
    working: new Set(),
    pending: new Set()
  }
  onLineageOrAgentChange(useAppStore.getState(), work, true)
  subscribeAppStoreKeys(
    [
      'agentStatusByPaneKey',
      'worktreeLineageById',
      'workspaceLineageByChildKey',
      'crossStoreLineageByStoreKey',
      'worktreesByRepo'
    ],
    () => onLineageOrAgentChange(useAppStore.getState(), work, false)
  )
}
