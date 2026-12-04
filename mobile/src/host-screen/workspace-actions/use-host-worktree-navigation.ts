import { useCallback } from 'react'
import type { useRouter } from 'expo-router'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../src/shared/sidebar-list/feed/sidebar-inputs-switch'
import { serverUpdateNeededNotice } from '../../host-route-notice'
import { floatingWorkspaceSessionPath } from '../../session/floating-workspace'
import { holdSessionLeave } from '../../session/session-leave-guard'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { workspaceRouteExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { noteLastVisitedWorktree } from '../../worktree/navigation/last-visited-worktree-by-host'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { worktreeActivate } from '../host-screen-operations'
import type { HostScreenState } from '../use-host-screen-state'

export function useHostWorktreeNavigation(args: {
  client: RpcClient | null
  clientForRow: (item: Pick<Worktree, 'hostId'>) => RpcClient | null
  connState: ConnectionState
  embedded: boolean
  hostCapabilities: readonly string[]
  hostId: string | undefined
  onSelectWorkspace?: () => void
  pathname: string
  router: ReturnType<typeof useRouter>
  state: HostScreenState
}) {
  const {
    client,
    clientForRow,
    connState,
    embedded,
    hostCapabilities,
    hostId,
    onSelectWorkspace,
    pathname,
    router,
    state
  } = args
  const { serverWorkspaces, setOptimisticActiveWorktreeIdentity, setServerNotice } = state

  // beforeNavigate runs unless the open session holds the leave, so a held tap leaves the target untouched.
  const navigateFromHostList = useCallback(
    (
      target: string,
      selectPane = false,
      beforeNavigate?: () => void,
      options?: { collapseSidebar?: boolean }
    ) => {
      if (!embedded) {
        beforeNavigate?.()
        router.push(target)
        return
      }
      // In the page every replace remounts the open session, even a pane tap, so only a no-op is not a leave.
      const noop = !selectPane && pathname === (target.split('?')[0] ?? target)
      if (!noop && holdSessionLeave()) {
        return
      }
      beforeNavigate?.()
      if (options?.collapseSidebar) {
        onSelectWorkspace?.()
      }
      if (noop) {
        return
      }
      if (pathname === `/h/${hostId}`) {
        router.push(target)
        return
      }
      router.replace(target)
    },
    [embedded, hostId, onSelectWorkspace, pathname, router]
  )

  const openWorktreeSession = useCallback(
    // A row not listed yet (a bot's home just made) opens from these fields alone.
    (item: Pick<Worktree, 'worktreeId' | 'hostId' | 'displayName' | 'repo'>, paneKey?: string) => {
      const server = serverWorkspaces.hosts.find((host) => host.hostId === item.hostId)
      if (server?.relay === 'update-needed') {
        setServerNotice(serverUpdateNeededNotice(server.label))
        return
      }
      const routeHost = workspaceRouteExecutionHost(client, hostCapabilities, item.hostId)
      if (routeHost === null) {
        return
      }
      // Use an empty missing hostId: the shell refuses /h//session, whereas the string undefined would name an accepted host.
      const executionHost = routeHost ? `&executionHost=${encodeURIComponent(routeHost)}` : ''
      const pane = paneKey ? `&paneKey=${encodeURIComponent(paneKey)}` : ''
      const target = `/h/${encodeURIComponent(hostId ?? '')}/session/${encodeURIComponent(item.worktreeId)}?name=${encodeURIComponent(item.displayName || item.repo)}${executionHost}${pane}`
      navigateFromHostList(
        target,
        Boolean(paneKey),
        () => {
          // Record this phone’s visit before navigation; a session opened in another page cannot publish its stored write back here.
          if (!ORCA_SIDEBAR_INPUTS_IS_MAIN) {
            setOptimisticActiveWorktreeIdentity(getWorktreeRowIdentity(item))
          } else if (hostId) {
            noteLastVisitedWorktree({
              hostId,
              worktreeId: item.worktreeId,
              executionHost: routeHost
            })
          }
          const rowClient = clientForRow(item)
          if (rowClient && connState === 'connected') {
            void worktreeActivate
              .request(rowClient, {
                worktree: `id:${item.worktreeId}`,
                notifyClients: false,
                navigation: 'caller'
              })
              .catch(() => null)
          }
        },
        { collapseSidebar: true }
      )
    },
    [
      client,
      clientForRow,
      connState,
      hostCapabilities,
      hostId,
      navigateFromHostList,
      serverWorkspaces,
      setOptimisticActiveWorktreeIdentity,
      setServerNotice
    ]
  )

  const openFloatingWorkspace = useCallback(() => {
    // The floating sentinel has no worktree record to activate; tabs.list hydrates its host-owned tabs.
    navigateFromHostList(floatingWorkspaceSessionPath(hostId), false, undefined, {
      collapseSidebar: true
    })
  }, [hostId, navigateFromHostList])

  return {
    navigateFromHostList,
    openFloatingWorkspace,
    openWorktreeSession
  }
}
