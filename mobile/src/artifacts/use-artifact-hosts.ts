import { useQueries } from '@tanstack/react-query'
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

export function useArtifactHosts(
  hosts: HostProfile[],
  open: boolean
): { hosts: HostProfile[]; refresh: () => Promise<HostProfile[]> } {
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
      enabled: open,
      gcTime: 0,
      staleTime: 0,
      retry: false,
      queryFn: async () => {
        clients ??= getClients()
        const client = clients.get(id)
        if (!client) {
          return false
        }
        const reply = await runRpcOperation(client, availability, undefined, {
          failWhenDisconnected: true,
          timeoutMs: 5000
        })
        return reply.accepted && reply.value
      }
    }))
  })
  const available = (replies: typeof results) =>
    hosts.filter((_, index) => replies[index].isSuccess && replies[index].data === true)
  return {
    // Wait for all computers before choosing one.
    hosts: open && results.some((result) => result.isFetching) ? [] : available(results),
    refresh: async () =>
      available(
        await Promise.all(results.map((result) => result.refetch({ cancelRefetch: false })))
      )
  }
}
