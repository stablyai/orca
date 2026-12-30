import { mapSettledWithConcurrency } from '../../../../../src/shared/concurrency/map-with-concurrency'
import { PrioritySemaphore } from '../../../../../src/shared/concurrency/priority-semaphore'
import { MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { readWhileBotLinkConnected } from '../../../bots/links/bot-link-connection-read'
import { decodeHostStatusReply, readHostStatusReply } from '../../../query/host-status-query'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { relaysToServers } from '../../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { peerBoundRpcClient } from '../../../worktree/execution-hosts/peer-bound-rpc-client'
import { serverRouteRpcClient } from '../../../worktree/execution-hosts/server-route-rpc-client'
import { relayHostsFeed } from '../../../worktree/execution-hosts/relay-hosts-feed'
import type { MobileSessionRouteParams } from '../../mobile-session-route'

type WorkerHost = Pick<
  MobileSessionRouteParams,
  'hostId' | 'executionHost' | 'expectedPeerFingerprint'
>
export type WorkerOrigin = WorkerHost & { getAllClients?: RpcClientContextValue['getAllClients'] }
type WorkerPeer = { route: WorkerHost; client: RpcClient; current: () => boolean }

export function sameWorkerConnection(client: RpcClient, current: () => boolean) {
  const generation = client.getGeneration?.()
  return () =>
    current() && client.getState() === 'connected' && client.getGeneration?.() === generation
}

/** A server alias belongs to the computer that answered. Only its recorded peer identifies the owner elsewhere. */
export async function findWorkerPeer(
  origin: WorkerOrigin,
  peer: string,
  current: () => boolean,
  deadline: number
): Promise<WorkerPeer | null> {
  const { getAllClients } = origin
  if (!getAllClients || !current()) {
    return null
  }
  const clients = getAllClients().filter(({ client }) => client.getState() === 'connected')
  const registered = (entry: (typeof clients)[number]) =>
    getAllClients().some(
      (live) =>
        live.hostId === entry.hostId &&
        live.client === entry.client &&
        live.pairedPeerFingerprint === entry.pairedPeerFingerprint
    )
  const direct = clients.find(
    ({ hostId, pairedPeerFingerprint }) =>
      pairedPeerFingerprint === peer &&
      (hostId !== origin.hostId || origin.executionHost?.startsWith('runtime:'))
  )
  if (direct) {
    return {
      route: { hostId: direct.hostId },
      client: direct.client,
      current: sameWorkerConnection(direct.client, () => current() && registered(direct))
    }
  }

  const stop = new AbortController()
  const read = <T>(client: RpcClient, request: (options: SendRequestOptions) => Promise<T>) => {
    const timeoutMs = Math.min(3000, deadline - Date.now())
    return readWhileBotLinkConnected(
      client,
      (signal) =>
        request({
          signal,
          timeoutMs,
          budgetSpansConnect: true,
          failWhenDisconnected: true,
          envelope: { idlePassive: true }
        }),
      { signal: stop.signal, timeoutMs }
    )
  }
  const status = async (client: RpcClient) =>
    decodeHostStatusReply(await read(client, (options) => readHostStatusReply(client, options)))
      ?.status

  // A slow server must not stall the next computer's catalog or an already verified match.
  const permits = new PrioritySemaphore(4)
  const probes: Promise<unknown>[] = []
  return new Promise((resolve) => {
    const catalogs = mapSettledWithConcurrency(clients, 4, async (entry) => {
      const { client, hostId } = entry
      const connected = sameWorkerConnection(
        client,
        () =>
          current() &&
          client.supportsWorkspacePeerRoutes?.() !== false &&
          client.carriesRpcEnvelope?.() !== false
      )
      const searching = () => !stop.signal.aborted && connected()
      if (!searching() || (!entry.pairedPeerFingerprint && hostId !== origin.hostId)) {
        return
      }
      const capabilities = (await status(client))?.capabilities ?? []
      if (
        !searching() ||
        !relaysToServers(client, capabilities) ||
        !capabilities.includes(MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY)
      ) {
        return
      }
      const servers = await read(client, () => relayHostsFeed(client).readAll())
      if (!searching() || !servers?.length) {
        return
      }
      probes.push(
        mapSettledWithConcurrency(servers, 4, async (server, index) => {
          const executionHost = server.hostId
          if (
            !searching() ||
            server.relay !== 'ready' ||
            (hostId === origin.hostId && executionHost === origin.executionHost)
          ) {
            return
          }
          const release = await permits.acquire(index)
          try {
            const routed = serverRouteRpcClient(client, executionHost)
            const live = sameWorkerConnection(routed, connected)
            if (!live() || stop.signal.aborted) {
              return
            }
            const answer = await status(routed)
            if (
              answer?.peerFingerprint !== peer ||
              !live() ||
              stop.signal.aborted ||
              !registered(entry)
            ) {
              return
            }
            resolve({
              route: { hostId, executionHost, expectedPeerFingerprint: peer },
              client: peerBoundRpcClient(routed, peer),
              current: () => live() && registered(entry)
            })
            stop.abort()
          } finally {
            release()
          }
        })
      )
    })
    void catalogs.then(() => Promise.all(probes)).then(() => resolve(null))
  })
}
