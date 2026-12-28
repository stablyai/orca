import { useAppStateView, useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useCallback, useMemo } from 'react'
import { useAppStoreKey, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { agentRowFields } from './worktree-agent-host-ownership'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  EMPTY_AGENT_ROWS,
  getSharedWorktreeAgentRowsSelector
} from './worktree-agent-rows-projection'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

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
  return hostId ? hostRows : rows
}

export function useSidebarAgentRows(worktreeId: string, active: boolean, hostId?: ExecutionHostId) {
  const rows = useWorktreeAgentRows(worktreeId, active, hostId)
  const display = useAppStoreKey('agentStatusByPaneKey', (status) => status.projection.display)
  return useMemo(() => rows.filter((row) => display.has(row.paneKey)), [rows, display])
}

export function useWorktreeAgentRow(paneKey: string): DashboardAgentRow | undefined {
  return useAgentPresentation(
    `row\0${paneKey}`,
    useCallback((p) => p.row(paneKey), [paneKey])
  )
}
