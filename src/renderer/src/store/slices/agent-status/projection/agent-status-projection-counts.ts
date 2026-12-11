import type { DashboardBucket } from '../../../../../../shared/agent-status/presentation/dashboard-snapshot'
import {
  dashboardRowBucketProjection,
  readAgentRowTurnRecords
} from '@/components/dashboard/rows/dashboard-row-bucket'
import { collectActiveDashboardOwnerIds } from '@/components/dashboard/snapshot/dashboard-snapshot-workspaces'
import {
  selectWorktreesByRepo,
  selectFolderWorkspaces
} from '../../../workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { readRecordChanges } from '../../../record-transitions/keyed-record-change-reads'
import { structuralValuesEqualIgnoringUndefined as equal } from '../../../../../../shared/collections/structural-value-equality'
import {
  type DashboardCounts,
  EMPTY_COUNTS,
  type CountedRow
} from './agent-status-projection-types'
import type { AgentStatusProjectionState } from './agent-status-projection-state'
import type { ProjectionRows } from './agent-status-projection-rows'

const EMPTY_ACTIVE_OWNERS: ReadonlySet<string> = new Set()

function stageBucketTotals(
  existingByWorktree: ReadonlyMap<string, DashboardCounts>,
  ownerUpdates: ReadonlyMap<string, Record<DashboardBucket, number>>,
  currentTotals: DashboardCounts,
  previousActiveOwners: ReadonlySet<string>,
  nextActiveOwners: ReadonlySet<string>
): Record<DashboardBucket, number> {
  const totals = { ...currentTotals }
  const adjustTotals = (counts: DashboardCounts, delta: number) => {
    for (const name of ['attention', 'working', 'done', 'idle'] as const) {
      totals[name] += counts[name] * delta
    }
  }
  for (const [owner, counts] of ownerUpdates) {
    if (previousActiveOwners.has(owner)) {
      adjustTotals(existingByWorktree.get(owner) ?? EMPTY_COUNTS, -1)
      adjustTotals(counts, 1)
    }
  }
  if (nextActiveOwners !== previousActiveOwners) {
    for (const [owner, existingCounts] of existingByWorktree) {
      const wasActive = previousActiveOwners.has(owner)
      const isActive = nextActiveOwners.has(owner)
      if (wasActive !== isActive) {
        adjustTotals(ownerUpdates.get(owner) ?? existingCounts, isActive ? 1 : -1)
      }
    }
    for (const [owner, counts] of ownerUpdates) {
      if (existingByWorktree.has(owner)) {
        continue
      }
      const wasActive = previousActiveOwners.has(owner)
      const isActive = nextActiveOwners.has(owner)
      if (wasActive !== isActive) {
        adjustTotals(counts, isActive ? 1 : -1)
      }
    }
  }
  return totals
}

export function stageProjectionCounts(
  data: AgentStatusProjectionState,
  state: AppState,
  prepared: ProjectionRows['prepared']
): () => void {
  const previous = data.inputs
  const countRows = new Map<string, { row: DashboardAgentRow; owner?: string } | undefined>()
  for (const [source, next] of prepared) {
    for (const key of data.rowsForSource.get(source) ?? []) {
      countRows.set(key, undefined)
    }
    for (const row of next.rows) {
      countRows.set(row.paneKey, { row, owner: next.worktreeId })
    }
  }
  if (state.acknowledgedAgentsByPaneKey !== previous?.acknowledgedAgentsByPaneKey) {
    const diff = previous
      ? readRecordChanges(state.acknowledgedAgentsByPaneKey, previous.acknowledgedAgentsByPaneKey)
      : null
    const keys =
      diff?.kind === 'addressed'
        ? diff.keys
        : new Set([
            ...Object.keys(state.acknowledgedAgentsByPaneKey ?? {}),
            ...Object.keys(previous?.acknowledgedAgentsByPaneKey ?? {})
          ])
    for (const key of keys) {
      if (!countRows.has(key)) {
        const row = data.rows.get(key)
        countRows.set(key, row ? { row, owner: data.ownerForSource.get(key) } : undefined)
      }
    }
  }
  const ownersUnchanged =
    previous !== null &&
    previous.repos === state.repos &&
    selectWorktreesByRepo(previous) === selectWorktreesByRepo(state) &&
    selectFolderWorkspaces(previous) === selectFolderWorkspaces(state)
  const countUpdates = new Map<string, CountedRow | undefined>()
  const ownerCounts = new Map<string, Record<DashboardBucket, number>>()
  const ownerAwakeCounts = new Map<string, Record<DashboardBucket, number>>()
  const adjustBucket = (
    target: Map<string, Record<DashboardBucket, number>>,
    existing: ReadonlyMap<string, DashboardCounts>,
    owner: string,
    bucket: DashboardBucket,
    delta: number
  ) => {
    let counts = target.get(owner)
    if (!counts) {
      target.set(owner, (counts = { ...(existing.get(owner) ?? EMPTY_COUNTS) }))
    }
    counts[bucket] += delta
  }
  const adjust = (row: CountedRow, delta: number) => {
    adjustBucket(ownerCounts, data.countsByWorktree, row.owner, row.bucket, delta)
    if (!row.sleeping) {
      adjustBucket(ownerAwakeCounts, data.awakeCountsByWorktree, row.owner, row.bucket, delta)
    }
  }
  if (countRows.size > 0) {
    const turnRecords = readAgentRowTurnRecords(state)
    for (const [key, value] of countRows) {
      const row = value?.row
      const owner = value?.owner
      const before = data.countedRows.get(key)
      const after =
        row && owner && row.rowSource !== 'subagent'
          ? {
              owner,
              bucket: dashboardRowBucketProjection(row, turnRecords).bucket,
              sleeping: row.entry.paneSleep !== undefined
            }
          : undefined
      if (
        before?.owner === after?.owner &&
        before?.bucket === after?.bucket &&
        before?.sleeping === after?.sleeping
      ) {
        continue
      }
      if (before) {
        adjust(before, -1)
      }
      if (after) {
        adjust(after, 1)
      }
      countUpdates.set(key, after)
    }
  }
  if (data.countsByWorktree.size === 0 && ownerCounts.size === 0) {
    return () => {
      if (!ownersUnchanged) {
        data.activeDashboardOwners = null
      }
      for (const [key, row] of countUpdates) {
        if (row) {
          data.countedRows.set(key, row)
        } else {
          data.countedRows.delete(key)
        }
      }
    }
  }
  const previousActiveOwners = data.activeDashboardOwners ?? EMPTY_ACTIVE_OWNERS
  const nextActiveOwners =
    ownersUnchanged && data.activeDashboardOwners !== null
      ? data.activeDashboardOwners
      : collectActiveDashboardOwnerIds(state)
  const totals = stageBucketTotals(
    data.countsByWorktree,
    ownerCounts,
    data.dashboardTotals,
    previousActiveOwners,
    nextActiveOwners
  )
  const awakeTotals = stageBucketTotals(
    data.awakeCountsByWorktree,
    ownerAwakeCounts,
    data.dashboardAwakeTotals,
    previousActiveOwners,
    nextActiveOwners
  )
  return () => {
    data.activeDashboardOwners = nextActiveOwners
    for (const [key, row] of countUpdates) {
      if (row) {
        data.countedRows.set(key, row)
      } else {
        data.countedRows.delete(key)
      }
    }
    for (const [owner, counts] of ownerCounts) {
      if (Object.values(counts).some(Boolean)) {
        data.countsByWorktree.set(owner, counts)
      } else {
        data.countsByWorktree.delete(owner)
      }
    }
    for (const [owner, counts] of ownerAwakeCounts) {
      if (Object.values(counts).some(Boolean)) {
        data.awakeCountsByWorktree.set(owner, counts)
      } else {
        data.awakeCountsByWorktree.delete(owner)
      }
    }
    const totalsChanged = !equal(totals, data.dashboardTotals)
    const awakeTotalsChanged = !equal(awakeTotals, data.dashboardAwakeTotals)
    if (totalsChanged) {
      data.dashboardTotals = totals
    }
    if (awakeTotalsChanged) {
      data.dashboardAwakeTotals = awakeTotals
    }
    if (totalsChanged || awakeTotalsChanged) {
      data.notices.add('dashboard-counts')
    }
  }
}
