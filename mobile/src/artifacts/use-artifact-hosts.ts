import { useQueries } from '@tanstack/react-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HostProfile } from '../host-catalog/host-profile'
import * as z from 'zod'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { useRpcClientContext } from '../transport/connection/client-context'

const availability = defineRpcOperation({
  name: 'artifacts.mobile-availability',
  method: 'artifacts.mobileAvailability',
  barrier: 'on-settle',
  acceptance: 'success-result-or-skip',
  read: rpcResultVariant('artifact-availability', z.boolean())
})

export async function checkArtifactAvailability(client: RpcClient) {
  const connectedAt = client.getLastConnectedAt()
  const generation = client.getGeneration?.()
  const reply = await runRpcOperation(client, availability, undefined, {
    failWhenDisconnected: true,
    timeoutMs: 5000
  })
  return reply.accepted ? { connectedAt, generation, enabled: reply.value } : null
}

export type ArtifactOffer = {
  hosts: HostProfile[]
  allCurrent: () => boolean
  isCurrent: (id: string, expected?: RpcClient) => boolean
}

export function useArtifactHosts(
  hosts: HostProfile[],
  enabled: boolean
): { listed: boolean; offer: ArtifactOffer; refresh: () => Promise<ArtifactOffer> } {
  const context = useRpcClientContext()
  const getClients = () =>
    new Map(context.getAllClients().map((entry) => [entry.hostId, entry.client]))
  let clients: ReturnType<typeof getClients> | undefined
  const results = useQueries({
    queries: hosts.map(({ id }) => ({
      queryKey: [
        'artifact-visibility',
        id,
        context.getClientId(id),
        context.getLastConnectedAt(id)
      ],
      enabled,
      gcTime: 0,
      staleTime: Infinity,
      retry: false,
      queryFn: async () => {
        clients ??= getClients()
        const client = clients.get(id)
        if (!client) {
          return null
        }
        const clientId = context.getClientId(id)
        const session = await checkArtifactAvailability(client)
        return session && { clientId, ...session }
      }
    }))
  })
  const available = (replies: typeof results): ArtifactOffer => {
    if (!replies.some((reply) => reply.data?.enabled)) {
      return { hosts: [], allCurrent: () => true, isCurrent: () => false }
    }
    const sessions = new Map(
      hosts.map(({ id }, index) => [id, replies[index]?.isSuccess ? replies[index].data : null])
    )
    const matches = (id: string, client: RpcClient | undefined) => {
      const session = sessions.get(id)
      return (
        session?.enabled === true &&
        client?.getState() === 'connected' &&
        session.clientId === context.getClientId(id) &&
        session.connectedAt === client.getLastConnectedAt() &&
        session.generation === client.getGeneration?.()
      )
    }
    const live = getClients()
    const eligible = hosts.filter(({ id }) => matches(id, live.get(id)))
    // One that reconnected while others were still answering is a change, not a computer without Artifacts.
    const offering = hosts.filter(({ id }) => sessions.get(id)?.enabled)
    return {
      hosts: eligible,
      allCurrent: () => {
        const latest = getClients()
        return offering.every(({ id }) => matches(id, latest.get(id)))
      },
      isCurrent: (id, expected) => {
        const client = getClients().get(id)
        return (!expected || expected === client) && matches(id, client)
      }
    }
  }
  const listing = getClients()
  return {
    // Keeps a connected computer's last answer while asking again, or after a failed ask, so the row stays put.
    listed: hosts.some(
      ({ id }, index) =>
        results[index]?.data?.enabled && listing.get(id)?.getState() === 'connected'
    ),
    // Wait for all computers before choosing one.
    offer: available(results.some((result) => result.isFetching) ? [] : results),
    refresh: async () =>
      available(
        await Promise.all(results.map((result) => result.refetch({ cancelRefetch: false })))
      )
  }
}
