import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getHoveredWorkspaceIdentity } from './hovered-workspace-identity'
import { computeRenderedSidebarRows } from '../../worktree-list/listing/rendered-sidebar-worktree-order'
import {
  buildShortcutTargetsFromRenderedRows,
  getPublishedVisibleWorktreeShortcutTargets
} from '../../worktree-list/listing/visible-worktrees'
import { computeVisibleWorktrees } from '../../worktree-list/listing/compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from '../../worktree-list/listing/visible-worktree-options-from-state'
import { getWorktreeLineageGroupKey } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getSidebarLineageParentsByIdentity } from '../../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import { isActiveSidebarWorkspace } from '../../../../../../shared/sidebar-list/selection/active-workspace'
import { getPinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  buildRowsByHostIdentity,
  type CrossStoreLineageInputs
} from '@/store/slices/worktrees/metadata/cross-store-lineage-records'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

type ChildWorkspacesToggleState = CrossStoreLineageInputs &
  Pick<AppState, 'activeWorkspaceExecutionHostId' | 'activeWorktreeId' | 'folderWorkspaces'>
type HoverDocument = NonNullable<Parameters<typeof getHoveredWorkspaceIdentity>[0]>

function resolveTargetWorktree(
  state: ChildWorkspacesToggleState,
  rows: ReadonlyMap<string, Worktree>,
  doc: HoverDocument
): Worktree | undefined {
  const hovered = getHoveredWorkspaceIdentity(doc)
  if (hovered) {
    return rows.get(hovered.hostIdentity)
  }
  const { activeWorktreeId: worktreeId, activeWorkspaceExecutionHostId: hostId } = state
  if (!worktreeId) {
    return undefined
  }
  if (parseWorkspaceKey(worktreeId)?.type !== 'folder') {
    return getWorktreeOnHostFromState(state, worktreeId, hostId ?? undefined)
  }
  const folders = [...rows.values()].filter((row) =>
    isActiveSidebarWorkspace(row, { worktreeId, hostId })
  )
  return folders.length === 1 ? folders[0] : undefined
}

export function resolveChildWorkspacesToggleGroupKey(
  state: ChildWorkspacesToggleState,
  renderedChipKeys: ReadonlySet<string>,
  doc: HoverDocument = document
): string | null {
  // Folder workspaces are sidebar rows too: they own chips and parent worktrees.
  const rows = buildRowsByHostIdentity(selectWorktreesByRepo(state), selectFolderWorkspaces(state))
  const target = resolveTargetWorktree(state, rows, doc)
  if (!target || target.isArchived) {
    return null
  }
  const ownKey = getWorktreeLineageGroupKey(target)
  if (renderedChipKeys.has(ownKey)) {
    return ownKey
  }
  const parent = getSidebarLineageParentsByIdentity(
    state.worktreeLineageById,
    rows,
    selectSidebarLineageParentIdentities(state, readRuntimeStatuses())
  ).get(getWorktreeHostIdentity(target))
  const parentKey = parent ? getWorktreeLineageGroupKey(parent) : null
  return parentKey && renderedChipKeys.has(parentKey) ? parentKey : null
}

/** Uses mounted rows so temporary reveal and drag policies match the existing chip. */
export function getRenderedLineageChipKeys(
  state: AppState,
  statuses: RuntimeStatuses
): Set<string> {
  let targets = getPublishedVisibleWorktreeShortcutTargets()
  if (targets === null) {
    const visibleWorktrees = computeVisibleWorktrees(
      selectWorktreesByRepo(state),
      [],
      buildVisibleWorktreeOptionsFromState(state, statuses, getIndexedRepoMap(state.repos))
    )
    targets = buildShortcutTargetsFromRenderedRows(
      computeRenderedSidebarRows(state, statuses, visibleWorktrees),
      getPinnedWorktreeDisplayPolicy(state.settings)
    )
  }
  return new Set(
    targets.flatMap((target) => (target.lineageGroupKey ? [target.lineageGroupKey] : []))
  )
}
