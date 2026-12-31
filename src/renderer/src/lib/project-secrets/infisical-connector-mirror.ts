import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import { sameInfisicalConnector } from '#shared/project/secrets/infisical-connector-config'

type ConnectorSnapshot = {
  connector: ProjectInfisicalConnector | null
  connectorStamp: string
  hasConnectorRevision: boolean
}

/** Snapshot peer connectors before touching the selected host, then conditionally publish the edit. */
export function prepareInfisicalConnectorMirror<Snapshot extends ConnectorSnapshot>(
  hosts: readonly ExecutionHostId[],
  previous: ProjectInfisicalConnector | null,
  desired: ProjectInfisicalConnector | null,
  transport: {
    read: (hostId: ExecutionHostId) => Promise<Snapshot | null>
    replace: (hostId: ExecutionHostId, snapshot: Snapshot) => Promise<void>
  }
) {
  const reads = Promise.allSettled(hosts.map(async (hostId) => transport.read(hostId)))
  return async (verifyPrimary: () => Promise<boolean>): Promise<ExecutionHostId[]> => {
    const peers = await reads
    if (!(await verifyPrimary().catch(() => false))) {
      return [...hosts]
    }
    const writes = await Promise.allSettled(
      hosts.map(async (hostId, index) => {
        const peer = peers[index]
        if (peer?.status !== 'fulfilled') {
          throw new Error('infisical_peer_unavailable')
        }
        const snapshot = peer.value
        if (!snapshot) {
          if (hostId === LOCAL_EXECUTION_HOST_ID) {
            return
          }
          throw new Error('infisical_peer_unavailable')
        }
        if (sameInfisicalConnector(snapshot.connector, desired)) {
          return
        }
        if (
          !sameInfisicalConnector(snapshot.connector, previous) &&
          (snapshot.connector !== null || snapshot.hasConnectorRevision)
        ) {
          throw new Error('infisical_connector_conflict')
        }
        await transport.replace(hostId, snapshot)
      })
    )
    return hosts.filter((_host, index) => writes[index]?.status === 'rejected')
  }
}
