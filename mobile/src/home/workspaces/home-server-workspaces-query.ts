import { MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  HOST_LIST_POLL_MS,
  readHostServerWorkspaces,
  type NO_HOST_LIST_INPUT
} from '../../host-screen/catalog/host-list-queries'
import { defineHostQuery } from '../../query/host-query'
import { readHostStatusReply } from '../../query/host-status-query'
import { readProbedHostCapabilities } from '../../transport/connection/host-status-probe-operations'
import { relaysToServers } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import {
  NO_SERVER_WORKSPACES,
  type ServerWorkspaces
} from '../../worktree/execution-hosts/server-workspaces'

/** A paired computer's relayed server rows for Home, which holds no host status of its own:
 *  the read asks for it first, as Home's bots read does. Live only, so nothing is stored. */
export const homeServerWorkspacesQuery = defineHostQuery<
  typeof NO_HOST_LIST_INPUT,
  ServerWorkspaces
>({
  family: 'relayHosts.workspaces.home',
  fetch: async (client, _target, _input, previous) => {
    const capabilities = readProbedHostCapabilities(await readHostStatusReply(client))
    if (capabilities === null) {
      return previous ?? NO_SERVER_WORKSPACES
    }
    if (!relaysToServers(client, capabilities)) {
      return NO_SERVER_WORKSPACES
    }
    return readHostServerWorkspaces(
      client,
      capabilities.includes(MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY),
      previous
    )
  },
  staleTime: HOST_LIST_POLL_MS,
  gcTime: 30 * 60_000,
  refetchOnWindowFocus: true,
  signal: { events: ['worktreesChanged', 'reposChanged'], floorMs: HOST_LIST_POLL_MS }
})
