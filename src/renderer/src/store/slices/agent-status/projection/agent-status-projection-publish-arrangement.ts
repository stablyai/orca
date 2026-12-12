import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import { resolveNativeChatActiveLayoutLeafId } from '@/components/native-chat/pane/routing/native-chat-leaf-routing'
import { isTerminalTabWideFallbackSafe as isNativeChatTabWideFallbackSafe } from '../../../../../../shared/agent-status/mobile-terminal-status-shaping'
import type { AppState } from '../../../types'
import { compareWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-order'
import { structuralValuesEqualIgnoringUndefined as equal } from '../../../../../../shared/collections/structural-value-equality'
import { applyAgentRowLineage } from '@/components/dashboard/rows/agent-row-lineage'
import {
  buildAgentRowLineageTree,
  type AgentRowLineageTree
} from '@/components/dashboard/rows/agent-row-lineage-model'
import { dedupeDisplayRows } from './agent-row-display-owner-transfer'
import { agentRowDisplayDotState } from '../../../../../../shared/agent-row-dot-state'
import type { AgentDotState } from '@/components/agent/status/AgentStateDot'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusProjectionState } from './agent-status-projection-state'
import type { ProjectionTopology } from './agent-status-projection-topology'
import type { ProjectionRows } from './agent-status-projection-rows'
import type { StagedProjectionRowsPublish } from './agent-status-projection-stage-rows'

type StagedTabIdentityUpdate = {
  readonly tabId: string
  readonly agentType: AgentType | undefined
  readonly unsafe: true | undefined
}

type StagedOwnerArrangement = {
  readonly owner: string
  readonly keys: readonly string[]
  readonly lineageUpdates: readonly { readonly paneKey: string; readonly row: DashboardAgentRow }[]
  readonly uniqueRows: readonly DashboardAgentRow[]
  readonly tree: AgentRowLineageTree<DashboardAgentRow>
  readonly dotStates: readonly AgentDotState[]
  readonly agentTypes: readonly AgentType[]
}

export type StagedProjectionArrangement = {
  readonly tabIdentityUpdates: readonly StagedTabIdentityUpdate[]
  readonly arrangedOwners: readonly StagedOwnerArrangement[]
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return false
    }
  }
  return true
}

/** Read-only staging pass: resolves tab-bar identities, sorting, and lineage trees before any mutation. */
export function stageProjectionArrangement(
  data: AgentStatusProjectionState,
  state: AppState,
  topology: ProjectionTopology,
  rows: ProjectionRows,
  stagedRows: StagedProjectionRowsPublish
): StagedProjectionArrangement {
  const { changedTabs } = topology
  const { prepared } = rows
  let identityTabs: ReadonlySet<string>
  if (prepared.size === 0) {
    identityTabs = changedTabs
  } else {
    const combined = new Set<string>(changedTabs)
    for (const row of prepared.values()) {
      if (row.tabId) {
        combined.add(row.tabId)
      }
    }
    identityTabs = combined
  }
  const tabIdentityUpdates: StagedTabIdentityUpdate[] = []
  for (const tabId of identityTabs) {
    const layout = state.terminalLayoutsByTabId[tabId]
    const leaf =
      layout && (layout.root || layout.activeLeafId)
        ? resolveNativeChatActiveLayoutLeafId(layout)
        : null
    const tabAccepted = stagedRows.stagedAcceptedByTab.has(tabId)
      ? stagedRows.stagedAcceptedByTab.get(tabId)
      : data.acceptedByTab.get(tabId)
    const firstKey = tabAccepted?.values().next().value
    const agentType = leaf
      ? state.agentStatusByPaneKey.get(`${tabId}:${leaf}`)?.agentType
      : layout && (layout.root || layout.activeLeafId)
        ? undefined
        : firstKey
          ? state.agentStatusByPaneKey.get(firstKey)?.agentType
          : undefined
    const unsafe = layout && !isNativeChatTabWideFallbackSafe(layout) ? true : undefined
    tabIdentityUpdates.push({ tabId, agentType, unsafe })
  }
  const arrangedOwners: StagedOwnerArrangement[] = []
  for (const owner of stagedRows.arrange) {
    const ownerKeys = stagedRows.stagedOwnerKeys.get(owner) ?? data.worktrees.get(owner)?.keys
    const sortedRows: DashboardAgentRow[] = []
    if (ownerKeys) {
      for (const key of ownerKeys) {
        const row = stagedRows.stagedRows.has(key)
          ? stagedRows.stagedRows.get(key)
          : data.rows.get(key)
        if (row) {
          sortedRows.push(row)
        }
      }
    }
    sortedRows.sort(compareWorktreeAgentRows)
    const linedRows = applyAgentRowLineage(sortedRows)
    const keys: string[] = []
    const lineageUpdates: { paneKey: string; row: DashboardAgentRow }[] = []
    for (let i = 0; i < linedRows.length; i += 1) {
      const row = linedRows[i]
      keys.push(row.paneKey)
      const previous =
        (stagedRows.stagedRows.has(row.paneKey)
          ? stagedRows.stagedRows.get(row.paneKey)
          : data.rows.get(row.paneKey)) ?? row
      if (!equal(previous.lineage, row.lineage)) {
        lineageUpdates.push({ paneKey: row.paneKey, row })
      }
    }
    const uniqueRows = dedupeDisplayRows(linedRows)
    arrangedOwners.push({
      owner,
      keys,
      lineageUpdates,
      uniqueRows,
      tree: buildAgentRowLineageTree(uniqueRows),
      dotStates: uniqueRows.map(agentRowDisplayDotState),
      agentTypes: uniqueRows.map((row) => row.agentType)
    })
  }
  return { tabIdentityUpdates, arrangedOwners }
}

/** Getter-free apply pass: commits precomputed tab identities, arrangements, and display updates. */
export function publishProjectionArrangement(
  data: AgentStatusProjectionState,
  stagedRows: StagedProjectionRowsPublish,
  stagedArrangement: StagedProjectionArrangement
): void {
  let changedIdentity = false
  for (let i = 0; i < stagedArrangement.tabIdentityUpdates.length; i += 1) {
    const { tabId, agentType, unsafe } = stagedArrangement.tabIdentityUpdates[i]
    if (data.tabTypes[tabId] !== agentType || data.unsafeTabs[tabId] !== unsafe) {
      changedIdentity = true
      if (agentType) {
        data.tabTypes[tabId] = agentType
      } else {
        delete data.tabTypes[tabId]
      }
      if (unsafe) {
        data.unsafeTabs[tabId] = unsafe
      } else {
        delete data.unsafeTabs[tabId]
      }
    }
  }
  if (changedIdentity) {
    data.tabProjection = { ...data.tabProjection, revision: data.tabProjection.revision + 1 }
  }
  for (let i = 0; i < stagedArrangement.arrangedOwners.length; i += 1) {
    const { owner, keys, lineageUpdates, uniqueRows, tree, dotStates, agentTypes } =
      stagedArrangement.arrangedOwners[i]
    data.touchedWorktrees.add(owner)
    const b = data.worktrees.get(owner)!
    for (let j = 0; j < lineageUpdates.length; j += 1) {
      const { paneKey, row } = lineageUpdates[j]
      data.rows.set(paneKey, row)
      data.notices.add(`row\0${paneKey}`)
    }
    if (!sameStringArray(b.arrangement, keys)) {
      b.arrangement = keys
    }
    const changedChildren = data.display.arrangePrecomputed(
      owner,
      uniqueRows,
      tree,
      dotStates,
      agentTypes
    )
    data.notices.add(`keys\0${owner}`)
    data.notices.add(`roots\0${owner}`)
    data.notices.add(`groups\0${owner}`)
    for (const key of changedChildren) {
      data.notices.add(`children\0${key}`)
    }
  }
  for (let i = 0; i < stagedRows.entries.length; i += 1) {
    const entry = stagedRows.entries[i]
    if (entry.next.worktreeId && !stagedRows.arrange.has(entry.next.worktreeId)) {
      for (let j = 0; j < entry.upsertedRows.length; j += 1) {
        const upserted = entry.upsertedRows[j]
        const parents = data.display.updateFacts(
          upserted.row.paneKey,
          upserted.dotState,
          upserted.agentType
        )
        for (const parent of parents) {
          data.notices.add(`children\0${parent}`)
        }
        if (!upserted.hasParentLineage) {
          data.notices.add(`groups\0${entry.next.worktreeId}`)
        }
      }
    }
  }
  for (const owner of stagedRows.cleanup) {
    const b = data.worktrees.get(owner)
    if (b && !b.keys.size && !b.counts.size) {
      data.worktrees.delete(owner)
      data.touchedWorktrees.add(owner)
      data.fullRows.delete(owner)
    }
  }
}
