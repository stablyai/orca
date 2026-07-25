import {
  useAppStateValue,
  useAppStateView,
  useAppViewExternalStore
} from '@/store/retained-views/app-state-view'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { agentRowFields } from './worktree-agent-host-ownership'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  EMPTY_AGENT_ROWS,
  getSharedWorktreeAgentRowsSelector
} from './worktree-agent-rows-projection'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import {
  getLivePaneCwdMap,
  getLivePaneCwdVersion,
  subscribeLivePaneCwd
} from '../../live-pane-cwd-registry'
import { applyLiveWorktreeMismatchLabels } from '../../worktree-agent-live-worktree-mismatch'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'

export function useAgentPresentation<T>(
  channel: string,
  read: (projection: AgentStatusProjection) => T,
  active = true
): T {
  const projection = useAppStoreKey('agentStatusByPaneKey', (status) => status.projection)
  const subscribe = useCallback(
    (listener: () => void) => projection.subscribe(channel, listener),
    [projection, channel]
  )
  const snapshot = useCallback(() => read(projection), [projection, read])
  return useAppViewExternalStore(active ? subscribe : subscribeToNothing, snapshot, snapshot)
}

/** Full output is materialized only for callers that consume the actual list. */
export function useWorktreeAgentRows(
  worktreeId: string,
  active = true,
  hostId?: ExecutionHostId
): DashboardAgentRow[] {
  const store = useAppStateView()
  const selectRows = useMemo(
    () => getSharedWorktreeAgentRowsSelector(worktreeId, hostId),
    [worktreeId, hostId]
  )
  const getRows = useCallback(
    () => (active ? selectRows(store.getState()) : EMPTY_AGENT_ROWS),
    [active, selectRows, store]
  )
  const rows = useAgentPresentation(`list\0${worktreeId}`, getRows, active && !hostId)
  // Host attribution also reads layouts, PTYs and ownership the workspace channel does not carry.
  const hostRows = useAppStoreFieldsWhen(
    active && Boolean(hostId),
    agentRowFields,
    selectRows,
    EMPTY_AGENT_ROWS
  )
  const baseRows = hostId ? hostRows : rows
  // Why: OSC 7 live cwd is outside the zustand store; version bumps only when a
  // confirmed pane cwd changes so cards do not re-render on ordinary title pings.
  const livePaneCwdVersion = useSyncExternalStore(
    active ? subscribeLivePaneCwd : subscribeToNothing,
    getLivePaneCwdVersion,
    getLivePaneCwdVersion
  )
  const selectSiblingWorktrees = useMemo(
    () => (state: AppState) => {
      if (!active || !state.worktreesByRepo) {
        return []
      }
      const repoId = getRepoIdFromWorktreeId(worktreeId)
      const attributed = getIndexedWorktreeMap(state.worktreesByRepo).get(worktreeId)
      return (state.worktreesByRepo[repoId] ?? []).filter(
        (worktree) =>
          worktree.hostId === undefined ||
          attributed?.hostId === undefined ||
          worktree.hostId === attributed.hostId
      )
    },
    [active, worktreeId]
  )
  const siblingWorktrees = useAppStateValue(useShallow(selectSiblingWorktrees))

  return useMemo(() => {
    void livePaneCwdVersion
    return applyLiveWorktreeMismatchLabels(baseRows, {
      liveCwdByPaneKey: getLivePaneCwdMap(),
      worktrees: siblingWorktrees
    })
  }, [baseRows, livePaneCwdVersion, siblingWorktrees])
}
export function useWorktreeAgentRow(paneKey: string): DashboardAgentRow | undefined {
  return useAgentPresentation(
    `row\0${paneKey}`,
    useCallback((p) => p.row(paneKey), [paneKey])
  )
}
