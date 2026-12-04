import { computeVisibleWorktrees } from './compute-visible-worktrees'

import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import '../controls/sidebar-filter-actions'
import {
  getVisibleWorkspaceHostIdSet,
  worktreeMatchesVisibleHost
} from './visible-worktree-host-scope'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  buildWorktreeComparator,
  sortWorktreesSmart
} from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import './visible-worktree-activity-inputs'
import { buildVisibleWorktreeOptionsFromState } from './visible-worktree-options-from-state'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getSettingsFocusedExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  readHiddenVmCheckouts,
  withoutHiddenVmWorktrees
} from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import {
  computeRenderedSidebarWorktreeOrder,
  computeRenderedSidebarWorktrees
} from './rendered-sidebar-worktree-order'

/** Publish rendered order for shortcut parity; [] means no visible rows, null means the list is unmounted. */
let _publishedVisibleIds: string[] | null = null
export type VisibleWorktreeShortcutTarget = {
  id: string
  executionHostId?: Worktree['hostId']
  lineageGroupKey?: string
}
let _publishedVisibleShortcutTargets: VisibleWorktreeShortcutTarget[] | null = null

const renderedSections = new Map<
  'chats' | 'projects',
  { ids: string[]; targets: VisibleWorktreeShortcutTarget[] }
>()

export function setVisibleWorktreeSection(
  section: 'chats' | 'projects',
  rows: { ids: string[]; targets: VisibleWorktreeShortcutTarget[] } | null
): void {
  if (rows) {
    renderedSections.set(section, rows)
  } else {
    renderedSections.delete(section)
  }
  const sections = ['projects', 'chats'] as const
  _publishedVisibleIds = renderedSections.size
    ? sections.flatMap((key) => renderedSections.get(key)?.ids ?? [])
    : null
  _publishedVisibleShortcutTargets = renderedSections.size
    ? sections.flatMap((key) => renderedSections.get(key)?.targets ?? [])
    : null
}

export function getPublishedVisibleWorktreeShortcutTargets():
  | readonly VisibleWorktreeShortcutTarget[]
  | null {
  return _publishedVisibleShortcutTargets
}

/** The unmounted list's visible rows in sidebar sort order, ranked per host copy like the mounted list. */
function computeUnmountedVisibleWorktrees(): Worktree[] {
  const state = useAppStore.getState()
  const allWorktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state)).filter(
    (w) => !w.isArchived
  )

  const repoMap = getIndexedRepoMap(state.repos)

  let sortedKeys: string[]

  if (state.sortBy === 'smart') {
    sortedKeys = sortWorktreesSmart(
      allWorktrees,
      state.tabsByWorktree,
      repoMap,
      state.agentStatusByPaneKey,
      state.runtimePaneTitlesByTabId,
      state.ptyIdsByTabId,
      state.migrationUnsupportedByPtyId,
      state.terminalLayoutsByTabId
    ).map(getWorktreeHostIdentity)
  } else {
    // Non-smart comparators ignore attention; the required argument protects smart-mode callers.
    const sorted = [...allWorktrees].sort(
      buildWorktreeComparator(state.sortBy, repoMap, Date.now(), new Map())
    )
    sortedKeys = sorted.map(getWorktreeHostIdentity)
  }

  const visibleHostIds = getVisibleWorkspaceHostIdSet(state)
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const visible = computeVisibleWorktrees(selectWorktreesByRepo(state), sortedKeys, {
    ...buildVisibleWorktreeOptionsFromState(state, readRuntimeStatuses(), repoMap),
    sortedByHostIdentity: true
  }).filter(
    (worktree) =>
      !worktree.isArchived &&
      worktreeMatchesVisibleHost(worktree, visibleHostIds, repoMap, defaultHostId)
  )
  // The mounted lists hide a VM's checkout until its create finishes; digits must not reach it.
  return withoutHiddenVmWorktrees(visible, readHiddenVmCheckouts())
}

export function getVisibleWorktreeIds(): string[] {
  if (_publishedVisibleIds) {
    return _publishedVisibleIds
  }
  // Grouping, pinning and main-worktree hoisting must also govern shortcut numbering.
  return computeRenderedSidebarWorktreeOrder(
    useAppStore.getState(),
    readRuntimeStatuses(),
    computeUnmountedVisibleWorktrees()
  )
}

export function getVisibleWorktreeShortcutTargets(): VisibleWorktreeShortcutTarget[] {
  if (_publishedVisibleShortcutTargets) {
    return _publishedVisibleShortcutTargets
  }
  const state = useAppStore.getState()
  if (!_publishedVisibleIds) {
    return toShortcutTargets(
      computeRenderedSidebarWorktrees(
        state,
        readRuntimeStatuses(),
        computeUnmountedVisibleWorktrees()
      )
    )
  }
  const visibleIds = _publishedVisibleIds
  const visibleIdRank = new Map(visibleIds.map((id, index) => [id, index]))
  const repoMap = getIndexedRepoMap(state.repos)
  const visibleHostIds = getVisibleWorkspaceHostIdSet(state)
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const worktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state))
    .filter(
      (worktree) =>
        !worktree.isArchived &&
        visibleIdRank.has(worktree.id) &&
        worktreeMatchesVisibleHost(worktree, visibleHostIds, repoMap, defaultHostId)
    )
    .sort((a, b) => (visibleIdRank.get(a.id) ?? 0) - (visibleIdRank.get(b.id) ?? 0))
  return toShortcutTargets(computeRenderedSidebarWorktrees(state, readRuntimeStatuses(), worktrees))
}

function toShortcutTargets(worktrees: readonly Worktree[]): VisibleWorktreeShortcutTarget[] {
  return worktrees.map((worktree) => ({
    id: worktree.id,
    ...(worktree.hostId ? { executionHostId: worktree.hostId } : {})
  }))
}
