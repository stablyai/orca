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
  t: Translate
) {
  const { serverWorkspaces } = state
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
    const connected = connState === 'connected'
    const base = connected ? state.worktrees : state.lastKnownWorktrees
    const servers = serverWorkspaces.worktrees
    const worktrees = applyWorktreeRowDisplayState(
      [
        ...(connected && state.catalogError === null ? base : base.map(withoutEmptyChats)),
        ...(connected ? servers : servers.map(withoutEmptyChats))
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
    connState,
    state.catalogError,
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
