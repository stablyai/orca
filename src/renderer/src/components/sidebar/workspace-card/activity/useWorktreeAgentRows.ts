import {
  agentRowDisplayDotState,
  isUnreadChatCompletion
} from '../../../../../../shared/agent-row-dot-state'
import { agentAttentionTurnAt } from '@/attention/agent-attention-acknowledgement'
import { useAppStateView, useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useStore } from 'zustand'
import type { DashboardAgentRow } from '@/components/dashboard/rows/dashboard-agent-row'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  createWorktreeAgentRowsSelector,
  EMPTY_AGENT_ROWS,
  getSharedWorktreeAgentRowsSelector
} from './worktree-agent-rows-projection'

const subscribeToNothing = (): (() => void) => () => {}

export function useAgentPresentation<T>(
  channel: string,
  read: (projection: AgentStatusProjection) => T,
  active = true
): T {
  const store = useAppStateView()
  const projection = useStore(store, (state) => state.agentStatusByPaneKey.projection)
  const subscribe = useCallback(
    (listener: () => void) => projection.subscribe(channel, listener),
    [projection, channel]
  )
  const snapshot = useCallback(() => read(projection), [projection, read])
  return useSyncExternalStore(active ? subscribe : subscribeToNothing, snapshot, snapshot)
}

/** Full output is materialized only for callers that consume the actual list. */
export function useWorktreeAgentRows(
  worktreeId: string,
  active = true,
  hostId?: ExecutionHostId
): DashboardAgentRow[] {
  const store = useAppStateView()
  // Live reads share the rollup's selector; a retained view's frozen state keeps its own memo.
  const live = useAppStateViewActive()
  const selectRows = useMemo(
    () =>
      live
        ? getSharedWorktreeAgentRowsSelector(worktreeId, hostId)
        : createWorktreeAgentRowsSelector(worktreeId, hostId),
    [live, worktreeId, hostId]
  )
  const getRows = useCallback(
    () => (active ? selectRows(store.getState()) : EMPTY_AGENT_ROWS),
    [active, selectRows, store]
  )
  const rows = useAgentPresentation(`list\0${worktreeId}`, getRows, active && !hostId)
  // Host attribution also reads layouts, PTYs and ownership the workspace channel does not carry.
  const hostRows = useSyncExternalStore(
    active && hostId ? store.subscribe : subscribeToNothing,
    getRows,
    getRows
  )
  return hostId ? hostRows : rows
}
export function useWorktreeAgentRow(paneKey: string): DashboardAgentRow | undefined {
  return useAgentPresentation(
    `row\0${paneKey}`,
    useCallback((p) => p.row(paneKey), [paneKey])
  )
}

export function useRowUnread(paneKey: string, row: DashboardAgentRow | undefined): boolean {
  const chat = row && isUnreadChatCompletion(paneKey, agentRowDisplayDotState(row), true)
  const unreadChat = useAgentPresentation(
    'unread-chats',
    useCallback((p) => p.unreadChats().has(paneKey), [paneKey]),
    Boolean(chat)
  )
  const store = useAppStateView()
  const active = useAppStateViewActive()
  const liveAcknowledgedAt = useAppStoreKeyWhen(
    active && !chat,
    'acknowledgedAgentsByPaneKey',
    (map) => map[paneKey] ?? 0,
    0
  )
  const readRetained = !active && !chat
  const readRetainedAcknowledgedAt = useCallback(
    () => (readRetained ? (store.getState().acknowledgedAgentsByPaneKey[paneKey] ?? 0) : 0),
    [paneKey, readRetained, store]
  )
  const retainedAcknowledgedAt = useSyncExternalStore(
    readRetained ? store.subscribe : subscribeToNothing,
    readRetainedAcknowledgedAt,
    readRetainedAcknowledgedAt
  )
  const acknowledgedAt = active ? liveAcknowledgedAt : retainedAcknowledgedAt
  return chat
    ? unreadChat
    : row?.rowSource === 'live' && acknowledgedAt < agentAttentionTurnAt(row.entry)
}
