import type { AppState } from '../../../types'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { compareWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-order'
import { agentRowEntriesEqual } from '@/components/sidebar/workspace-card/activity/worktree-agent-live-index-patch'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { agentTypeToIconAgent } from '../../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import type { TabAgentPane } from '@/lib/agent-session/tab-identity/tab-agent-status-index'
import { structuralValuesEqualIgnoringUndefined as equal } from '../../../../../../shared/collections/structural-value-equality'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { EMPTY_KEYS, type PreparedRow } from './agent-status-projection-types'
import type { AgentStatusProjectionState } from './agent-status-projection-state'
import type { ProjectionTopology } from './agent-status-projection-topology'
import type { ProjectionRows } from './agent-status-projection-rows'

export type StagedUpsertedRow = {
  readonly row: DashboardAgentRow
  readonly storedRow: DashboardAgentRow
  readonly worktreeId: string
  readonly changed: boolean
  readonly dotState: AgentDotState
  readonly agentType: AgentType
  readonly hasParentLineage: boolean
}

export type StagedProjectionRowEntry = {
  readonly key: string
  readonly next: PreparedRow
  readonly deletedRows: readonly { readonly rowKey: string; readonly oldOwner?: string }[]
  readonly upsertedRows: readonly StagedUpsertedRow[]
  readonly hasAccepted: boolean
  readonly afterHandle: string | undefined
  readonly orphanWorktreeId: string | undefined
  readonly nextTab: string | undefined
  readonly icon:
    | { readonly tabId: string; readonly done: boolean; readonly pane: TabAgentPane }
    | undefined
}

export type StagedProjectionRowsPublish = {
  readonly entries: readonly StagedProjectionRowEntry[]
  readonly arrange: ReadonlySet<string>
  readonly cleanup: ReadonlySet<string>
  readonly stagedRows: ReadonlyMap<string, DashboardAgentRow | null>
  readonly stagedOwnerKeys: ReadonlyMap<string, ReadonlySet<string>>
  readonly stagedAcceptedByTab: ReadonlyMap<string, ReadonlySet<string>>
}

function hasPaneKey(rows: readonly { paneKey: string }[], targetKey: string): boolean {
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].paneKey === targetKey) {
      return true
    }
  }
  return false
}

/** Read-only staging pass: evaluates every user-object property before any projection table is mutated. */
export function stageProjectionRowsPublish(
  data: AgentStatusProjectionState,
  state: AppState,
  topology: ProjectionTopology,
  rows: ProjectionRows
): StagedProjectionRowsPublish {
  const { ownerOf } = topology
  const arrange = new Set<string>()
  const cleanup = new Set<string>()
  const stagedRows = new Map<string, DashboardAgentRow | null>()
  const stagedOwnerKeys = new Map<string, Set<string>>()
  const stagedAcceptedByTab = new Map<string, Set<string>>()
  const stagedAcceptedTabByKey = new Map<string, string | undefined>()
  const stagedRowsForSource = new Map<string, readonly string[] | undefined>()
  const stagedOwnerForSource = new Map<string, string | undefined>()

  const ownerKeysOf = (owner: string): Set<string> => {
    let keys = stagedOwnerKeys.get(owner)
    if (!keys) {
      keys = new Set(data.worktrees.get(owner)?.keys)
      stagedOwnerKeys.set(owner, keys)
    }
    return keys
  }

  const acceptedSetOf = (tabId: string): Set<string> => {
    let keys = stagedAcceptedByTab.get(tabId)
    if (!keys) {
      keys = new Set(data.acceptedByTab.get(tabId))
      stagedAcceptedByTab.set(tabId, keys)
    }
    return keys
  }

  const entries: StagedProjectionRowEntry[] = []
  for (const [key, next] of rows.prepared) {
    const previousContribution = data.contributions.get(key)
    if (previousContribution) {
      cleanup.add(previousContribution.worktreeId)
    }
    if (next.contribution) {
      cleanup.add(next.contribution.worktreeId)
    }
    const oldKeys = stagedRowsForSource.has(key)
      ? (stagedRowsForSource.get(key) ?? EMPTY_KEYS)
      : (data.rowsForSource.get(key) ?? EMPTY_KEYS)
    const oldOwner = stagedOwnerForSource.has(key)
      ? stagedOwnerForSource.get(key)
      : data.ownerForSource.get(key)
    if (oldOwner) {
      cleanup.add(oldOwner)
    }
    if (next.worktreeId) {
      cleanup.add(next.worktreeId)
    }
    const deletedRows: { rowKey: string; oldOwner?: string }[] = []
    for (const rowKey of oldKeys) {
      if (oldOwner !== next.worktreeId || !hasPaneKey(next.rows, rowKey)) {
        deletedRows.push({ rowKey, oldOwner })
        if (oldOwner) {
          ownerKeysOf(oldOwner).delete(rowKey)
          arrange.add(oldOwner)
        }
        stagedRows.set(rowKey, null)
      }
    }
    const upsertedRows: StagedUpsertedRow[] = []
    for (const row of next.rows) {
      if (!next.worktreeId) {
        continue
      }
      const ownerKeys = ownerKeysOf(next.worktreeId)
      const prior = stagedRows.has(row.paneKey)
        ? (stagedRows.get(row.paneKey) ?? undefined)
        : data.rows.get(row.paneKey)
      if (
        !ownerKeys.has(row.paneKey) ||
        !prior ||
        compareWorktreeAgentRows(prior, row) !== 0 ||
        prior.entry.orchestration?.parentPaneKey !== row.entry.orchestration?.parentPaneKey ||
        prior.entry.terminalHandle !== row.entry.terminalHandle ||
        prior.entry.orchestration?.parentTerminalHandle !==
          row.entry.orchestration?.parentTerminalHandle ||
        prior.entry.orchestration?.coordinatorHandle !== row.entry.orchestration?.coordinatorHandle
      ) {
        arrange.add(next.worktreeId)
      }
      ownerKeys.add(row.paneKey)
      const changed =
        !prior ||
        !agentRowEntriesEqual(prior.entry, row.entry) ||
        !equal(prior, { ...row, entry: prior.entry, lineage: prior.lineage })
      const storedRow = prior?.lineage ? { ...row, lineage: prior.lineage } : row
      if (changed) {
        stagedRows.set(row.paneKey, storedRow)
      }
      upsertedRows.push({
        row,
        storedRow,
        worktreeId: next.worktreeId,
        changed,
        dotState: agentRowDisplayDotState(row),
        agentType: row.agentType,
        hasParentLineage: Boolean(row.lineage?.parentPaneKey)
      })
    }
    if (next.rows.length && next.worktreeId) {
      stagedRowsForSource.set(
        key,
        next.rows.length === 1 ? [next.rows[0].paneKey] : next.rows.map((row) => row.paneKey)
      )
      stagedOwnerForSource.set(key, next.worktreeId)
    } else {
      stagedRowsForSource.set(key, undefined)
      stagedOwnerForSource.set(key, undefined)
    }
    const entry = state.agentStatusByPaneKey.get(key)
    const hasAccepted = entry !== undefined
    const afterHandle = entry?.terminalHandle
    const orphanWorktreeId =
      entry?.state === 'done' && entry.worktreeId && next.tabId && !ownerOf(next.tabId)
        ? entry.worktreeId
        : undefined
    const oldTab = stagedAcceptedTabByKey.has(key)
      ? stagedAcceptedTabByKey.get(key)
      : data.acceptedTabByKey.get(key)
    const nextTab = entry ? next.tabId : undefined
    if (oldTab && oldTab !== nextTab) {
      acceptedSetOf(oldTab).delete(key)
    }
    if (nextTab) {
      acceptedSetOf(nextTab).add(key)
    }
    stagedAcceptedTabByKey.set(key, nextTab)
    const agent = agentTypeToIconAgent(entry?.agentType)
    const parsed = parsePaneKey(key)
    const icon =
      agent && entry && parsed
        ? {
            tabId: parsed.tabId,
            done: entry.state === 'done',
            pane: { leafId: parsed.leafId, agent }
          }
        : undefined
    entries.push({
      key,
      next,
      deletedRows,
      upsertedRows,
      hasAccepted,
      afterHandle,
      orphanWorktreeId,
      nextTab,
      icon
    })
  }
  return { entries, arrange, cleanup, stagedRows, stagedOwnerKeys, stagedAcceptedByTab }
}
