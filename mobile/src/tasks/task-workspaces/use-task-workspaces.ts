import { useCallback, useMemo } from 'react'
import { useHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import {
  HOST_LIST_BACKSTOP_POLL_MS,
  HOST_LIST_TARGET,
  hostServerWorkspacesInput,
  hostServerWorkspacesQuery,
  hostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../../host-screen/catalog/host-list-queries'
import { workspaceRouteHref } from '../../navigation/workspace-execution-host'
import { useRouteShown } from '../../navigation/route-shown'
import { useHostQuery } from '../../query/host-query'
import { relaysToServers } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { ServerWorkspaces } from '../../worktree/execution-hosts/server-workspaces'
import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { ProviderViewProjectionModel } from '../project-board/use-mobile-tasks-provider-view-projection'
import { linkedTaskWorkspaces, workspaceForTask, type TaskWorkspace } from './task-workspaces'

const NO_WORKSPACES: TaskWorkspace[] = []

// Module-level, so an agent's terminal output redraws nothing here unless a linked row changed.
const linkedOnHost = ({ worktrees }: WorktreeCatalogSnapshot) => linkedTaskWorkspaces(worktrees)
const linkedOnServers = ({ worktrees }: ServerWorkspaces) => linkedTaskWorkspaces(worktrees)

/** Which workspace works on each task, from the host list's own reads, and how to open it. */
export function useTaskWorkspaces(model: ProviderViewProjectionModel) {
  const { connState, desktopClient, hostCapabilities, hostId, router } = model
  const { statusReadable } = useHostProtocolGates()
  const relays = desktopClient !== null && relaysToServers(desktopClient, hostCapabilities)
  const subscribed = useRouteShown()
  const host = { hostId, client: connState === 'connected' ? desktopClient : null }
  const own = useHostQuery(hostWorktreeCatalogQuery, host, HOST_LIST_TARGET, NO_HOST_LIST_INPUT, {
    subscribed,
    refetchInterval: HOST_LIST_BACKSTOP_POLL_MS,
    select: linkedOnHost
  })
  const servers = useHostQuery(
    hostServerWorkspacesQuery,
    host,
    HOST_LIST_TARGET,
    hostServerWorkspacesInput(statusReadable ? hostCapabilities : null),
    {
      enabled: relays,
      subscribed,
      refetchInterval: HOST_LIST_BACKSTOP_POLL_MS,
      select: linkedOnServers
    }
  )
  const workspaces = useMemo(
    () => [...(own.data ?? NO_WORKSPACES), ...(servers.data ?? NO_WORKSPACES)],
    [own.data, servers.data]
  )
  // Until both lists are in, a task without a workspace may only look like one.
  const workspacesRead =
    (own.data !== undefined || own.isFetched) &&
    (!relays || servers.data !== undefined || servers.isFetched)
  const workspaceFor = useCallback(
    (item: TaskItem) => workspaceForTask(item, workspaces),
    [workspaces]
  )
  const openTaskWorkspace = useCallback(
    ({ worktreeId, name, executionHost }: TaskWorkspace) => {
      const params = new URLSearchParams({ name })
      const route = `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}`
      router.push(workspaceRouteHref(`${route}?${params.toString()}`, executionHost))
    },
    [hostId, router]
  )
  return { ...model, workspaceFor, workspacesRead, openTaskWorkspace }
}

export type TaskWorkspacesModel = ReturnType<typeof useTaskWorkspaces>
