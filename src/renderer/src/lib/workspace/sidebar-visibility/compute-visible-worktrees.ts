import type { Repo } from '../../../../../shared/repository/repo-types'
import type { HiddenProjects } from '../../../../../shared/project/catalog/hidden-projects'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorktreeLineage } from '../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../../../../shared/execution-host/execution-host'
import { withoutUnlistedSessionWorkspaces } from '@/store/terminals/hydration/unlisted-session-workspaces'
import { getRepoRowsBehindMap } from '@/store/repos/repository-catalog-index'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectVisibleSidebarWorktreesMarkingHidden,
  type VisibleSidebarWorktrees,
  withoutBotListedWorktrees
} from '../../../../../shared/sidebar-list/selection/visible-worktrees'
import {
  withoutPoppedOutAncestorMap,
  withoutPoppedOutWorktrees
} from '../../../../../shared/sidebar-list/windows/popped-out-workspace-filter'
import {
  withoutRelayedWslCopies,
  type RelayedWslCopies
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import type { WindowOwnershipLookup } from '../../../../../shared/window-ownership/window-ownership-lookup'
import type { SidebarLineageParentIdentities } from '../../../../../shared/sidebar-list/lineage/worktree-lineage-projection'
import type { BrowserActivityTab } from './visible-worktree-activity-inputs'
import { buildDesktopWorkspaceRowFactReader } from './desktop-workspace-row-facts'
import { sidebarWorkspaceRowFilters } from './sidebar-filter-actions'
import { getLineageAncestorIndex, getSortedWorktreeRankIndex } from './visible-worktree-indexes'

// Separate store binding avoids attention-slice import cycles; shared builders retain the filter rules.

export type VisibleWorktreeOptions = {
  filterRepoIds: readonly string[]
  showSleepingWorkspaces: boolean
  tabsByWorktree: Record<string, Pick<TerminalTab, 'id'>[]> | null
  ptyIdsByTabId?: Record<string, string[]> | null
  worktreeIdsWithLivePty?: ReadonlySet<string>
  browserTabsByWorktree?: Record<string, BrowserActivityTab[]> | null
  worktreeIdsWithLiveAgent: ReadonlySet<string>
  worktreeIdsWithStructuredChat?: ReadonlySet<string>
  hideDefaultBranchWorkspace: boolean
  hideAutomationGeneratedWorkspaces: boolean
  hideCliCreatedWorkspaces: boolean
  hideDetachedHeadWorkspaces: boolean
  hideWorkspacesFromOtherDevices: boolean
  pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
  alwaysShowDefaultBranchWorkspace?: boolean
  repoMap: Map<string, Repo>
  hiddenProjects: HiddenProjects
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  defaultHostId: ExecutionHostId
  worktreeLineageById: Record<string, WorktreeLineage>
  /** selectSidebarLineageParentIdentities: present only while a store holds a cross-store parent. */
  lineageParentIdentities?: SidebarLineageParentIdentities
  injectLineageAncestors?: boolean
  preserveLineageParentOrder?: boolean
  forcedVisibleWorktreeIds?: readonly string[]
  forcedVisibleWorktreeIdentities?: readonly string[]
  /** The sorted keys are host identities (the stamp sort's), not bare ids, so a same-id pair keeps two ranks. */
  sortedByHostIdentity?: boolean
  /** Exempt from the sleeping sweep only; unlike forcedVisibleWorktreeIds, every other filter still applies. */
  sleepingSweepExemptWorktreeIds?: ReadonlySet<string>
  /** Host identities listed under their bot instead of their project; not a filter, so muting and filter counts ignore it. */
  botListedWorktreeIdentities?: ReadonlySet<string>
  relayedWslCopies?: RelayedWslCopies
  /** Host identities from selectUnusedBareStores; neither rows nor lineage ancestors. */
  unusedBareStores?: ReadonlySet<string>
  /** Foreign-owned workspaces never read as asleep in this window, and drop off when hidePoppedOutWorkspaces is on. */
  windowOwnership?: WindowOwnershipLookup
  thisWindowKey?: string
  hidePoppedOutWorkspaces?: boolean
}

const companionFilteredCache = new WeakMap<readonly Worktree[], readonly Worktree[]>()

function normalizeWorktreePathKey(hostId: string | undefined, worktreePath: string): string {
  let normalized = worktreePath.includes('\\') ? worktreePath.replaceAll('\\', '/') : worktreePath
  if (normalized.endsWith('/')) {
    normalized = normalized.replace(/\/+$/, '')
  }
  const canonical =
    normalized.length >= 3 &&
    normalized.charCodeAt(1) === 58 &&
    normalized.charCodeAt(2) === 47 &&
    ((normalized.charCodeAt(0) >= 65 && normalized.charCodeAt(0) <= 90) ||
      (normalized.charCodeAt(0) >= 97 && normalized.charCodeAt(0) <= 122))
      ? normalized.toLowerCase()
      : normalized
  return `${hostId ?? 'local'}::${canonical}`
}

function withoutCompanionTaskFolderWorktrees(rows: readonly Worktree[]): readonly Worktree[] {
  const cached = companionFilteredCache.get(rows)
  if (cached) {
    return cached
  }
  let companionKeys: Set<string> | undefined
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    const members = row.taskFolderMembers
    if (!members) {
      continue
    }
    const anchorKey = normalizeWorktreePathKey(row.hostId, row.path)
    for (let j = 0; j < members.length; j += 1) {
      const { checkoutPath, sourcePath } = members[j]
      if (!checkoutPath || checkoutPath === sourcePath) {
        continue
      }
      const memberKey = normalizeWorktreePathKey(row.hostId, checkoutPath)
      if (memberKey !== anchorKey) {
        ;(companionKeys ??= new Set()).add(memberKey)
      }
    }
  }
  const result =
    !companionKeys || companionKeys.size === 0
      ? rows
      : rows.filter((row) => !companionKeys.has(normalizeWorktreePathKey(row.hostId, row.path)))
  companionFilteredCache.set(rows, result)
  return result
}

export function computeVisibleWorktrees(
  worktreesByRepo: Record<string, Worktree[]>,
  sortedKeys: readonly string[],
  opts: VisibleWorktreeOptions
): Worktree[] {
  return computeVisibleWorktreesMarkingHidden(worktreesByRepo, sortedKeys, opts).worktrees
}

export function computeVisibleWorktreesMarkingHidden(
  worktreesByRepo: Record<string, Worktree[]>,
  sortedKeys: readonly string[],
  opts: VisibleWorktreeOptions
): VisibleSidebarWorktrees {
  const rankByKey = getSortedWorktreeRankIndex(sortedKeys)
  const keyOf = opts.sortedByHostIdentity
    ? getWorktreeHostIdentity
    : (worktree: Worktree) => worktree.id
  const resolveHostId = (worktree: Worktree): ExecutionHostId =>
    getWorktreeExecutionHostId(worktree, opts.repoMap.get(worktree.repoId), opts.defaultHostId)
  const { unusedBareStores } = opts
  const listedRows = withoutCompanionTaskFolderWorktrees(
    withoutBotListedWorktrees(
      withoutUnlistedSessionWorkspaces(getIndexedAllWorktrees(worktreesByRepo), (repoId) =>
        getRepoRowsBehindMap(opts.repoMap, repoId)
      ),
      opts.botListedWorktreeIdentities
    )
  )
  const visible = selectVisibleSidebarWorktreesMarkingHidden({
    rows: withoutPoppedOutWorktrees(
      unusedBareStores?.size
        ? listedRows.filter((row) => !unusedBareStores.has(getWorktreeHostIdentity(row)))
        : listedRows,
      opts.hidePoppedOutWorkspaces,
      opts.windowOwnership,
      resolveHostId,
      opts.thisWindowKey
    ),
    ancestorByIdentity: withoutPoppedOutAncestorMap(
      getLineageAncestorIndex(worktreesByRepo, unusedBareStores),
      opts.hidePoppedOutWorkspaces,
      opts.windowOwnership,
      resolveHostId,
      opts.thisWindowKey
    ),
    botListedWorktreeIdentities: opts.botListedWorktreeIdentities,
    rankOf: (worktree) => rankByKey.get(keyOf(worktree)),
    filters: sidebarWorkspaceRowFilters(opts),
    facts: buildDesktopWorkspaceRowFactReader(opts),
    worktreeLineageById: opts.worktreeLineageById,
    lineageParentIdentities: opts.lineageParentIdentities,
    isFolderProjectAnchor: opts.hiddenProjects.isFolderProjectAnchor,
    filterRepoIds: opts.filterRepoIds,
    injectLineageAncestors: opts.injectLineageAncestors,
    preserveLineageParentOrder: opts.preserveLineageParentOrder,
    forcedVisibleWorktreeIds: opts.forcedVisibleWorktreeIds,
    forcedVisibleWorktreeIdentities: opts.forcedVisibleWorktreeIdentities
  })
  const worktrees = withoutRelayedWslCopies(
    visible.worktrees,
    getWorktreeHostIdentity,
    opts.relayedWslCopies
  )
  return worktrees === visible.worktrees ? visible : { ...visible, worktrees }
}

export function computeVisibleWorktreeIds(
  worktreesByRepo: Record<string, Worktree[]>,
  sortedKeys: readonly string[],
  opts: VisibleWorktreeOptions
): string[] {
  return computeVisibleWorktrees(worktreesByRepo, sortedKeys, opts).map((worktree) => worktree.id)
}
