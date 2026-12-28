import type { AppState } from '@/store/types'
import { structuredAgentSessionOwnerInputs } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { forEachChangedKey } from '@/components/sidebar/workspace-card/slots/worktree-card-slot-layout-invalidation'
import { agentRowFields } from '@/components/sidebar/workspace-card/activity/worktree-agent-host-ownership'
import {
  DASHBOARD_BUCKET_ORDER,
  type DashboardBucket
} from '#shared/agent-status/presentation/dashboard-snapshot'
import type { DashboardBotLineage } from '../snapshot/dashboard-bot-lineage'
import { dashboardBotKey, resolveDashboardRowOwner } from '../snapshot/dashboard-snapshot-bot'
import {
  collectActiveDashboardWorkspaces,
  type ActiveDashboardWorkspace
} from '@/store/slices/agent-status/projection/dashboard-snapshot-workspaces'
import {
  EMPTY_COUNTS,
  type DashboardCounts
} from '@/store/slices/agent-status/projection/agent-status-projection-types'

export const dashboardBotCountFields = [
  ...agentRowFields,
  'workspaceLineageByChildKey',
  'acknowledgedAgentsByPaneKey'
] as const

type DashboardBotCountsState = Pick<AppState, (typeof dashboardBotCountFields)[number]>

/** The sidebar tracks the default view even when the board is unmounted. */
export function createDashboardBotCountsReader(
  lineage: DashboardBotLineage
): (state: DashboardBotCountsState) => DashboardCounts {
  let inputs: readonly unknown[] = []
  let cursor = 0
  let acknowledged: AppState['acknowledgedAgentsByPaneKey'] | undefined
  let workspaces: Map<string, ActiveDashboardWorkspace[]>
  const hidden = new Map<string, DashboardBucket>()
  let excluded = { ...EMPTY_COUNTS }
  let result: DashboardCounts | undefined

  return (state) => {
    const projection = state.agentStatusByPaneKey.projection
    const next = [
      projection,
      state.unifiedTabsByWorktree,
      state.workspaceLineageByChildKey,
      state.terminalLayoutsByTabId,
      state.ptyIdsByTabId,
      ...structuredAgentSessionOwnerInputs(state)
    ]
    const sameOwners = next.every((value, index) => inputs[index] === value)
    if (
      sameOwners &&
      result &&
      cursor === projection.changeCursor() &&
      acknowledged === state.acknowledgedAgentsByPaneKey
    ) {
      return result
    }
    const hiddenKeys = state.settings?.experimentalAgentDashboardHiddenBotKeys
    const rows = projection.dashboardCountedRows()
    const update = (key: string): void => {
      const previous = hidden.get(key)
      if (previous) {
        excluded[previous]--
        hidden.delete(key)
      }
      const counted = rows.get(key)
      const row = projection.row(key)
      if (!counted || !row) {
        return
      }
      const copies = workspaces.get(counted.owner)
      if (!copies) {
        return
      }
      const twins = copies.length > 1 ? copies : undefined
      for (const workspace of copies) {
        const owner = resolveDashboardRowOwner(state, lineage, workspace, row, twins)
        if (owner && owner !== 'workspace' && hiddenKeys?.includes(dashboardBotKey(owner))) {
          hidden.set(key, counted.bucket)
          excluded[counted.bucket]++
          break
        }
      }
    }
    const changed = sameOwners ? projection.changesSince(cursor) : null
    if (changed) {
      changed.forEach(update)
      // Acknowledging Done can move a row to Idle without changing the agent status.
      forEachChangedKey(acknowledged, state.acknowledgedAgentsByPaneKey, update)
    } else {
      workspaces = Map.groupBy(collectActiveDashboardWorkspaces(state, false), (w) => w.worktree.id)
      hidden.clear()
      excluded = { ...EMPTY_COUNTS }
      for (const key of rows.keys()) {
        update(key)
      }
    }
    inputs = next
    cursor = projection.changeCursor()
    acknowledged = state.acknowledgedAgentsByPaneKey
    const counts = { ...projection.dashboardCounts() }
    for (const bucket of DASHBOARD_BUCKET_ORDER) {
      counts[bucket] -= excluded[bucket]
    }
    if (!result || DASHBOARD_BUCKET_ORDER.some((bucket) => counts[bucket] !== result?.[bucket])) {
      result = counts
    }
    return result
  }
}
