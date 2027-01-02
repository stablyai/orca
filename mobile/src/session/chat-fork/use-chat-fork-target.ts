import { useMemo } from 'react'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isLocalExecutionHost } from '#shared/execution-host/execution-host'
import { useHostQuery } from '../../query/host-query'
import {
  HOST_LIST_TARGET,
  hostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../../host-screen/catalog/host-list-queries'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMobileRegisteredAgentsState } from '../native-chat/agent-session/use-mobile-registered-agent'

export type ChatForkWorkspaceRow = { worktreeId: string; name: string; detail: string }

const NO_AGENTS: readonly TuiAgent[] = []
const NO_ROWS: readonly ChatForkWorkspaceRow[] = []

/** The chosen host's workspaces a fork can open in: its own, unarchived, other than the source. */
export function useChatForkWorkspaceRows(
  client: RpcClient | null,
  hostId: string,
  excludeWorktreeId: string | null
): readonly ChatForkWorkspaceRow[] {
  const { data } = useHostQuery(
    hostWorktreeCatalogQuery,
    { hostId, client },
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT
  )
  return useMemo(
    () =>
      data
        ? data.worktrees
            .filter(
              (row) =>
                row.worktreeId !== excludeWorktreeId &&
                row.isArchived !== true &&
                (!row.hostId || isLocalExecutionHost(row.hostId))
            )
            .map((row) => ({
              worktreeId: row.worktreeId,
              name: row.displayName?.trim() || row.branch || row.worktreeId,
              // The project and branch tell same-name workspaces apart.
              detail: [row.repo, row.branch].filter(Boolean).join(' · ')
            }))
        : NO_ROWS,
    [data, excludeWorktreeId]
  )
}

/** The agents the chosen host can start as a chat; null while unread, empty once reads give up.
 *  Discovery retries a failed read and reads again after a reconnect. */
export function useChatForkTargetAgents(client: RpcClient | null): readonly TuiAgent[] | null {
  const { rows, failed } = useMobileRegisteredAgentsState(client, true)
  return useMemo(
    () => (rows ? rows.map((row) => row.agent).filter(isTuiAgent) : failed ? NO_AGENTS : null),
    [rows, failed]
  )
}
