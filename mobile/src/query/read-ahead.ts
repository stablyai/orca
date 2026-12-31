import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { openHostRequests } from './host-request-stall'

const MAX_READS_AHEAD = 4
// Well under the 60 the bridge allows (#87481), so what the person asks for is never refused.
const BUSY_REQUESTS = 20

const readsOut = new WeakMap<RpcClient, number>()

/** Sends a read nobody asked for yet, or nothing (null) while the computer is away or the line is busy. */
export function readAhead<T>(client: RpcClient, read: () => Promise<T>): Promise<T> | null {
  const out = readsOut.get(client) ?? 0
  if (
    client.getState() !== 'connected' ||
    out >= MAX_READS_AHEAD ||
    openHostRequests(client) >= BUSY_REQUESTS
  ) {
    return null
  }
  readsOut.set(client, out + 1)
  const answer = read()
  const settle = () => readsOut.set(client, (readsOut.get(client) ?? 1) - 1)
  void answer.then(settle, settle)
  return answer
}
