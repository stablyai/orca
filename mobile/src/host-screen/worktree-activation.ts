import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { worktreeActivate } from './host-screen-operations'

const SAME_OPEN_MS = 2_000

type RowActivation = {
  worktreeId: string
  generation: number
  at: number
  reply: Promise<RpcResponse>
}

// The activation a row tap sent, until the session it opens takes it.
const rowActivations = new WeakMap<RpcClient, RowActivation>()

const connectionGeneration = (client: RpcClient) => client.getGeneration?.() ?? 0

/** Opens the workspace on its computer without moving other paired clients to it. */
export function activateWorktree(client: RpcClient, worktreeId: string): Promise<RpcResponse> {
  return worktreeActivate.request(client, {
    worktree: `id:${worktreeId}`,
    notifyClients: false,
    navigation: 'caller'
  })
}

export function activateTappedWorktree(client: RpcClient, worktreeId: string): void {
  const reply = activateWorktree(client, worktreeId)
  reply.catch(() => {})
  rowActivations.set(client, {
    worktreeId,
    generation: connectionGeneration(client),
    at: Date.now(),
    reply
  })
}

/** The opened session's activation: the tap's own when that was just now and worked, else a new one. */
export function activateOpenedWorktree(
  client: RpcClient,
  worktreeId: string,
  isOpen: () => boolean
): Promise<RpcResponse> {
  const ask = () => activateWorktree(client, worktreeId)
  const sent = rowActivations.get(client)
  rowActivations.delete(client)
  return sent?.worktreeId === worktreeId &&
    sent.generation === connectionGeneration(client) &&
    Date.now() - sent.at < SAME_OPEN_MS
    ? sent.reply.then(
        (reply) => (reply.ok || !isOpen() ? reply : ask()),
        (error: unknown) => {
          if (isOpen()) {
            return ask()
          }
          throw error
        }
      )
    : ask()
}
