import {
  getExpandedWorktreeOccurrences,
  type WorktreeOccurrencePlan
} from '../../../../src/shared/sidebar-list/lineage/worktree-occurrence-plan'
import { workspaceActivityAt } from '../workspace-list/workspace-activity'
import type { WorkspaceListItem, Worktree } from '../workspace-list/workspace-list-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { resolveLineageParentsByPolicy } from '../../../../src/shared/worktree/lineage/workspace-lineage-graph'
import type { WorkspaceLineageEdge } from '../../../../src/shared/worktree/lineage-types'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  buildCrossStoreLineageViewOfRows,
  OWN_LINEAGE_STORE_KEY,
  type CrossStoreLineageView
} from '../../../../src/shared/worktree/lineage/cross-store-lineage-resolution'
import {
  NO_WORKTREE_HOST_CONTEXT,
  type WorktreeHostContextOf
} from '../row-presentation/worktree-host-context-labels'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'
import { getWorktreeLineageGroupKey } from '../../../../src/shared/sidebar-list/sections/group-keys'

type WorktreeLineageIdentitySource = Pick<Worktree, 'worktreeId' | 'hostId'>

export function getMobileWorkspaceLineageGroupKey(worktree: WorktreeLineageIdentitySource): string {
  return getWorktreeLineageGroupKey({ id: worktree.worktreeId, hostId: worktree.hostId })
}

/** The row fields lineage reads; a caller may resolve over a projection of its rows. */
export type MobileLineageRow = Pick<
  Worktree,
  | 'worktreeId'
  | 'hostId'
  | 'repoId'
  | 'workspaceKind'
  | 'isArchived'
  | 'parentWorktreeId'
  | 'worktreeInstanceId'
  | 'lineageWorktreeInstanceId'
  | 'parentWorktreeInstanceId'
  | 'crossStoreParent'
  | 'workspaceLineage'
>

function hasValidLineageParent(worktree: MobileLineageRow, parent: MobileLineageRow): boolean {
  if (
    worktree.lineageWorktreeInstanceId === undefined &&
    worktree.parentWorktreeInstanceId === undefined
  ) {
    return true
  }
  // Match desktop’s instance guard so path reuse cannot attach a new workspace to stale lineage.
  return (
    worktree.worktreeInstanceId === worktree.lineageWorktreeInstanceId &&
    parent.worktreeInstanceId === worktree.parentWorktreeInstanceId
  )
}

/** The stores a host's list spans, by the identities the host checked: its own (its status
 * descriptor) and each server it relays (its verified descriptor). */
export type MobileLineageStores = {
  ownInstallationId: string | undefined
  servers: readonly Pick<MobileRelayHost, 'hostId' | 'installationId'>[]
}

/** One computer's rows and stores, in a list that spans computers: lineage never crosses scopes. */
export type MobileLineageScope = {
  key: string
  stores: MobileLineageStores
}

type ResolutionRow<Row extends MobileLineageRow = MobileLineageRow> = {
  worktree: Row
  id: string
  hostId: ExecutionHostId
  instanceId: string | undefined
  isArchived: boolean
}

function getResolutionRows<Row extends MobileLineageRow>(
  worktrees: readonly Row[]
): Map<string, ResolutionRow<Row>> {
  return new Map(
    worktrees.map((worktree) => [
      getWorktreeRowIdentity(worktree),
      {
        worktree,
        id: worktree.worktreeId,
        // Rows the host lists without a host id are its own: only relayed server rows name one.
        hostId: worktree.hostId ?? LOCAL_EXECUTION_HOST_ID,
        instanceId: worktree.worktreeInstanceId,
        isArchived: worktree.isArchived === true
      }
    ])
  )
}

// Unchecked wire data: a newer host may send a shape this build cannot read.
function readFolderEdge(worktree: MobileLineageRow): WorkspaceLineageEdge | undefined {
  const edge = worktree.workspaceLineage
  return edge && typeof edge.parentWorkspaceKey === 'string' ? edge : undefined
}

/** The stores' identities a cross-store record is checked against, or none without a record. */
function getCrossStoreView(
  rows: ReadonlyMap<string, ResolutionRow>,
  stores: MobileLineageStores | undefined
): CrossStoreLineageView | undefined {
  if (!stores || ![...rows.values()].some((row) => row.worktree.crossStoreParent)) {
    return undefined
  }
  const installationIds = new Map<string, string | undefined>([
    [OWN_LINEAGE_STORE_KEY, stores.ownInstallationId]
  ])
  for (const server of stores.servers) {
    const parsed = parseExecutionHostId(server.hostId)
    if (parsed?.kind === 'runtime') {
      installationIds.set(parsed.environmentId, server.installationId)
    }
  }
  return buildCrossStoreLineageViewOfRows(
    rows.values(),
    (row) => row.worktree.crossStoreParent,
    installationIds
  )
}

/** Children keyed by parent row identity, over valid edges between the given rows: a worktree parent,
 * else a folder workspace parent in the child's store, else (with `stores`) a parent on another
 * machine; lineage loops nest nothing.
 * Edges resolve over every row, then `filterRepoIds` keeps those with both ends shown: a hidden
 * twin must still make a parent ambiguous. */
export function getMobileWorkspaceLineageChildren<Row extends MobileLineageRow>(
  listed: readonly Row[],
  stores?: MobileLineageStores,
  filterRepoIds: readonly string[] = [],
  /** A host's own folder record for a row that does not report its folder parent itself. */
  folderRecordOf?: (row: Row) => WorkspaceLineageEdge | undefined,
  scopeOf?: (row: Row) => MobileLineageScope | undefined
): Map<string, Row[]> {
  const groups = new Map<string, { rows: Row[]; stores: MobileLineageStores | undefined }>()
  for (const row of listed) {
    const scope = scopeOf?.(row)
    const key = scope?.key ?? ''
    const group = groups.get(key)
    if (group) {
      group.rows.push(row)
    } else {
      groups.set(key, { rows: [row], stores: scope?.stores ?? stores })
    }
  }
  // The shared policy: worktree parent, then folder workspace, then another store. The phone trusts
  // an older host's edge without instance ids and keeps its loops, as it always has.
  const resolved = [...groups.values()].flatMap((group) => {
    const rows = getResolutionRows(group.rows)
    return [
      ...resolveLineageParentsByPolicy(rows, {
        sameStoreParentOf: (row) => {
          const parentId = row.worktree.parentWorktreeId
          const parent = parentId
            ? rows.get(
                getWorktreeRowIdentity({ worktreeId: parentId, hostId: row.worktree.hostId })
              )
            : undefined
          return parent && parent !== row && hasValidLineageParent(row.worktree, parent.worktree)
            ? parent
            : undefined
        },
        crossStoreLineage: getCrossStoreView(rows, group.stores),
        folderRecordOf: (row) => readFolderEdge(row.worktree) ?? folderRecordOf?.(row.worktree),
        keepSameStoreCycles: true
      })
    ]
  })
  const parentByChild = new Map(resolved.map(([child, parent]) => [child, parent.worktree]))
  const shown = (row: Row): boolean =>
    filterRepoIds.length === 0 || filterRepoIds.includes(row.repoId)
  const childrenByParentId = new Map<string, Row[]>()
  for (const worktree of listed) {
    const parent = parentByChild.get(getWorktreeRowIdentity(worktree))
    // A folder workspace spans projects, so the project filter never hides it as a parent.
    if (
      !parent ||
      !shown(worktree) ||
      (!shown(parent) && parent.workspaceKind !== 'folder-workspace')
    ) {
      continue
    }
    const parentIdentity = getWorktreeRowIdentity(parent)
    const children = childrenByParentId.get(parentIdentity) ?? []
    children.push(worktree)
    childrenByParentId.set(parentIdentity, children)
  }
  return childrenByParentId
}

export function getMobileOccurrenceRows(
  plan: WorktreeOccurrencePlan<Worktree>,
  sectionKey: string,
  collapsedGroups: ReadonlySet<string>,
  hostContextOf: WorktreeHostContextOf = NO_WORKTREE_HOST_CONTEXT
): WorkspaceListItem[] {
  const occurrences = plan.bySection.get(sectionKey) ?? []
  const expanded = getExpandedWorktreeOccurrences(occurrences, (worktree) =>
    collapsedGroups.has(getMobileWorkspaceLineageGroupKey(worktree))
  )
  let next = 0
  return expanded.map((occurrence, index) => {
    next += 1
    // The occurrences up to the next listed one are those this row's collapse removed.
    let hiddenActivityAt = 0
    for (; next < occurrences.length && occurrences[next] !== expanded[index + 1]; next += 1) {
      hiddenActivityAt = Math.max(
        hiddenActivityAt,
        workspaceActivityAt(occurrences[next]!.row) ?? 0
      )
    }
    return {
      row: occurrence.row,
      view: {
        ...hostContextOf(occurrence.row),
        sectionListKey: occurrence.key,
        lineageDepth: occurrence.depth,
        lineageChildCount: occurrence.childCount,
        lineageCollapsed:
          occurrence.childCount > 0 &&
          collapsedGroups.has(getMobileWorkspaceLineageGroupKey(occurrence.row)),
        ...(hiddenActivityAt > 0 ? { hiddenActivityAt } : {}),
        isLastLineageChild: occurrence.isLastChild,
        showProjectName: occurrence.showProjectName
      }
    }
  })
}
