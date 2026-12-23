import { useMemo } from 'react'
import type { Translate } from '../../i18n/mobile-i18n'
import { useHostDescriptor } from '../../host-descriptors/host-descriptor-store'
import type { ConnectionState } from '../../transport/connection/connection-state'
import {
  serverHostHealth,
  serverHostHealthLabels
} from '../../worktree/execution-hosts/server-host-health'
import { withServerHosts } from '../../worktree/execution-hosts/server-workspaces'
import { buildWorktreeHostContextOf } from '../../worktree/row-presentation/worktree-host-context-labels'
import {
  applyWorktreeRowDisplayState,
  withoutEmptyChats
} from '../../worktree/row-presentation/worktree-host-row-identity'
import type { HostWorktreeCatalog } from '../catalog/use-host-worktree-catalog'
import type { HostScreenState } from '../use-host-screen-state'

/** The desktop's platform: its own report, or the paired descriptor's before that lands. */
export function useResolvedHostPlatform(
  state: HostScreenState,
  hostId: string | undefined
): NodeJS.Platform | null {
  const descriptorPlatform = useHostDescriptor(hostId)?.platform ?? null
  return state.hostPlatform ?? descriptorPlatform
}

export function useHostDisplayWorktrees(
  connState: ConnectionState,
  state: HostScreenState,
  hostPlatform: NodeJS.Platform | null,
  t: Translate,
  catalog: Pick<HostWorktreeCatalog, 'localChatsLive' | 'serverChatsLive'>
) {
  const { serverWorkspaces } = state
  const connected = connState === 'connected'
  const localLive = connected && catalog.localChatsLive && state.catalogError === null
  const serversLive = connected && catalog.serverChatsLive
  const hostLabelById = useMemo(
    () => withServerHosts(state.hostLabelById, serverWorkspaces.hosts, (host) => host.label),
    [state.hostLabelById, serverWorkspaces.hosts]
  )
  const hostHealthById = useMemo(
    () => withServerHosts(state.hostHealthById, serverWorkspaces.hosts, serverHostHealth),
    [state.hostHealthById, serverWorkspaces.hosts]
  )
  const hostHealthLabelById = useMemo(
    () => serverHostHealthLabels(serverWorkspaces.hosts, t),
    [serverWorkspaces.hosts, t]
  )
  return useMemo(() => {
    // Use live rows only while connected; connecting/handshaking must preserve the cached list too.
    const base = connected ? state.worktrees : state.lastKnownWorktrees
    const servers = serverWorkspaces.worktrees
    const worktrees = applyWorktreeRowDisplayState(
      [
        ...(localLive ? base : base.map(withoutEmptyChats)),
        ...(serversLive ? servers : servers.map(withoutEmptyChats))
      ],
      state.sleptIds,
      state.optimisticActiveWorktreeIdentity
    )
    const hostContextOf = buildWorktreeHostContextOf(worktrees, {
      repoHostIdByRepoId: state.repoHostIdByRepoId,
      hostLabelById,
      hostPlatform,
      hostHealthById,
      hostHealthLabelById
    })
    return { worktrees, hostContextOf }
  }, [
    connected,
    localLive,
    serversLive,
    state.worktrees,
    state.lastKnownWorktrees,
    serverWorkspaces.worktrees,
    state.sleptIds,
    state.optimisticActiveWorktreeIdentity,
    state.repoHostIdByRepoId,
    hostLabelById,
    hostPlatform,
    hostHealthById,
    hostHealthLabelById
  ])
}
