import { createAcpAgentConnection } from '../process/acp-agent-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { AcpSharedServerPool } from './acp-shared-server-pool'
import { closeAdapterWithSharedServers } from './acp-shared-server-process'
import { onAcpSharedRelayChats } from './acp-shared-server-relay-keep'
import { antigravityRelayOwnershipEnabled } from './acp-shared-server-start'

export { closeAdapterWithSharedServers }

/** Returns the adapter's shared server pool when its spec opts in and uses the real connection. */
export function resolveAcpSharedServerPool(
  deps: Pick<
    AcpStructuredSessionAdapterDeps,
    'spec' | 'connect' | 'sharedServerPool' | 'dataDirectory'
  >
): AcpSharedServerPool | undefined {
  const pool =
    deps.sharedServerPool ??
    (deps.spec.sharedServer && deps.connect === createAcpAgentConnection
      ? new AcpSharedServerPool({
          relayOwnership: () => antigravityRelayOwnershipEnabled(deps.spec.agent)
        })
      : undefined)
  if (pool && deps.spec.agent === 'antigravity') {
    onAcpSharedRelayChats({
      dropped: () => {},
      holds: (chatKey, relayId) => pool.kept.holds(chatKey, relayId),
      stopKeptChat: (input) =>
        pool.kept.stopKeptChat({ ...input, dataDirectory: deps.dataDirectory })
    })
  }
  pool?.watchRetire(deps.spec.launchAccount?.onSharedServersRetire)
  return pool
}
