import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { useRouteOffline } from '../../components/host-connection/RouteOfflineBanner'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useLauncherFrame } from './launcher-frame'

/** The offline line under the box, for whichever computer Start needs. */
export function useLauncherOffline(args: {
  hostId: string | undefined
  desktopState: ConnectionState
  /** The picked project's own computer; a bot has its own. */
  project: { repoServer: ExecutionHostId | undefined; client: RpcClient | null } | null
  projectState: ConnectionState
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
}): ReturnType<typeof useRouteOffline> {
  const { desktopState, project } = args
  const machine = useLauncherFrame()?.machine
  // A server can be out while the computer that reaches it is there.
  const server = desktopState === 'connected' ? project?.repoServer : undefined
  const offline = useRouteOffline({
    hostId: args.hostId,
    host:
      project && server
        ? {
            name: args.hostLabelById?.get(server) ?? '',
            client: project.client,
            online: args.projectState === 'connected'
          }
        : undefined
  })
  return server || !machine ? offline : { ...offline, hostName: machine.label }
}
