import { useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { sameWorktreeIdSet } from '@/lib/workspace/activity/worktree-activity-state'
import { getWorktreeIdsWithUnfinishedAgent } from '@/lib/workspace/activity/unfinished-agent-worktrees'
import type { ActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { inactiveWorkspaceClock } from '../../../../../../shared/workspace-view/inactive-workspace-visibility'

export type InactiveWorkspaceInputs = {
  filters: { hideInactiveWorkspaces: boolean; inactiveWorkspaceDays: number }
  facts: {
    inactiveWorkspaceNow: number
    lastVisitedAtByWorktreeId: Readonly<Record<string, number>> | undefined
    activeWorktreeId: string | null
    worktreeActivityStamps: ActivityStamps | undefined
    worktreeIdsWithUnfinishedAgent: ReadonlySet<string> | undefined
  }
}

const CLOCK_TICK_MS = 10 * 60_000
const floorToHour = (now: number): number => inactiveWorkspaceClock(true, now)

/** Recomputes only when an input map changes, and keeps the prior Set while its members are the same. */
function createUnfinishedAgentSelector() {
  let inputs: readonly unknown[] = []
  let previous = new Set<string>()
  return (
    statuses: ReadonlyMap<string, AgentStatusEntry>,
    tabs: Record<string, readonly { id: string }[]>,
    ptys: Record<string, string[]>
  ): ReadonlySet<string> => {
    if (inputs[0] === statuses && inputs[1] === tabs && inputs[2] === ptys) {
      return previous
    }
    inputs = [statuses, tabs, ptys]
    const next = getWorktreeIdsWithUnfinishedAgent(statuses, tabs, ptys)
    previous = sameWorktreeIdSet(previous, next) ? previous : next
    return previous
  }
}

/** The store inputs "Hide inactive" reads; inert while it is off so unrelated writes cannot re-render. */
export function useInactiveWorkspaceInputs(): InactiveWorkspaceInputs {
  const hideInactiveWorkspaces = useAppStore((s) => s.hideInactiveWorkspaces)
  const inactiveWorkspaceDays = useAppStore((s) => s.inactiveWorkspaceDays)
  // Wall time on a shared, visibility-gated tick; the snapshot only changes on the hour.
  const hourNow = useNowSnapshot(CLOCK_TICK_MS, floorToHour, hideInactiveWorkspaces)
  const lastVisitedAtByWorktreeId = useAppStore((s) =>
    // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- "Hide inactive" reads every visit; only while it is on, and visits change on focus, not on status updates.
    s.hideInactiveWorkspaces ? s.lastVisitedAtByWorktreeId : undefined
  )
  const activeWorktreeId = useAppStore((s) =>
    s.hideInactiveWorkspaces ? s.activeWorktreeId : null
  )
  const worktreeActivityStamps = useAppStore((s) =>
    s.hideInactiveWorkspaces ? s.worktreeActivityStamps : undefined
  )
  const [selectUnfinishedAgents] = useState(createUnfinishedAgentSelector)
  const worktreeIdsWithUnfinishedAgent = useAppStore((s) =>
    s.hideInactiveWorkspaces
      ? selectUnfinishedAgents(s.agentStatusByPaneKey, s.tabsByWorktree, s.ptyIdsByTabId)
      : undefined
  )
  const inactiveWorkspaceNow = hideInactiveWorkspaces ? hourNow : 0
  return useMemo(
    () => ({
      filters: { hideInactiveWorkspaces, inactiveWorkspaceDays },
      facts: {
        inactiveWorkspaceNow,
        lastVisitedAtByWorktreeId,
        activeWorktreeId,
        worktreeActivityStamps,
        worktreeIdsWithUnfinishedAgent
      }
    }),
    [
      hideInactiveWorkspaces,
      inactiveWorkspaceDays,
      inactiveWorkspaceNow,
      lastVisitedAtByWorktreeId,
      activeWorktreeId,
      worktreeActivityStamps,
      worktreeIdsWithUnfinishedAgent
    ]
  )
}
