import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import {
  SecretRequestsFrame,
  type SecretRequestCard
} from '../../../src/shared/secret-requests/secret-request-contract'
import { HOSTS_BEFORE, isMethodMissing } from '../../../src/shared/older-versions/hosts-before'

const NONE: readonly SecretRequestCard[] = []
// Why 5 s: a host ends a stream rarely; reopen without hammering it.
const RETRY_MS = 5_000

const StreamErrorFrame = z.looseObject({
  type: z.literal('error'),
  error: z.looseObject({ code: z.string().optional() }).optional()
})

const respondOperation = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'secret-requests.respond',
    method: 'secretRequests.respond',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('secret-request-response', z.looseObject({ state: z.string() }))
  })
)

export type MobileSecretResponse = { decision: 'provide'; value: string } | { decision: 'decline' }

/** One host's stream, reopened after it ends; an older host without the method stays quiet. */
function watchClient(
  client: RpcClient,
  onCards: (cards: readonly SecretRequestCard[]) => void
): () => void {
  let stop: (() => void) | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  const open = (): void => {
    retry = undefined
    stop = client.subscribe('secretRequests.subscribe', {}, (raw) => {
      const streamError = StreamErrorFrame.safeParse(raw)
      const frame = streamError.success ? null : SecretRequestsFrame.safeParse(raw)
      if (frame?.success && frame.data.type === 'snapshot') {
        onCards(frame.data.requests)
        return
      }
      if (!streamError.success && !frame?.success) {
        return
      }
      onCards(NONE)
      const error = streamError.success ? streamError.data.error : undefined
      if (
        !isMethodMissing(error, HOSTS_BEFORE.v1_4_327) &&
        error?.code !== 'forbidden' &&
        retry === undefined
      ) {
        stop?.()
        retry = setTimeout(open, RETRY_MS)
      }
    })
  }
  open()
  return () => {
    clearTimeout(retry)
    stop?.()
  }
}

/** Requests from the paired computer and each reachable server; an answer goes back to the host that asked. */
export function useMobileSecretRequests(
  clients: ReadonlyMap<string, RpcClient>,
  connState: ConnectionState
): {
  open: readonly SecretRequestCard[]
  respond: (card: SecretRequestCard, response: MobileSecretResponse) => Promise<void>
} {
  const [byHost, setByHost] = useState<
    ReadonlyMap<string, { client: RpcClient; cards: readonly SecretRequestCard[] }>
  >(() => new Map())
  const watching = useRef(new Map<string, { client: RpcClient; stop: () => void }>())
  const live = connState === 'connected' ? clients : null

  useEffect(() => {
    const setCards = (host: string, client: RpcClient, cards: readonly SecretRequestCard[]) =>
      setByHost((current) => {
        if (cards.length === 0 && !current.has(host)) {
          return current
        }
        const next = new Map(current)
        if (cards.length === 0) {
          next.delete(host)
        } else {
          next.set(host, { client, cards })
        }
        return next
      })
    // Diff by host so a server joining or leaving keeps another card's typed value.
    for (const [host, watched] of watching.current) {
      if (live?.get(host) !== watched.client) {
        watched.stop()
        watching.current.delete(host)
        setCards(host, watched.client, NONE)
      }
    }
    for (const [host, client] of live ?? []) {
      if (!watching.current.has(host)) {
        const stop = watchClient(client, (cards) => setCards(host, client, cards))
        watching.current.set(host, { client, stop })
      }
    }
  }, [live])

  useEffect(() => {
    const current = watching.current
    return () => {
      current.forEach(({ stop }) => stop())
      current.clear()
    }
  }, [])

  const open = useMemo(() => {
    const cards = [...byHost.values()].flatMap((entry) => entry.cards)
    return cards.length ? cards.sort((a, b) => a.createdAt - b.createdAt) : NONE
  }, [byHost])

  const respond = useCallback(
    async (card: SecretRequestCard, response: MobileSecretResponse): Promise<void> => {
      const client = [...byHost.values()].find((entry) =>
        entry.cards.some((shown) => shown.id === card.id)
      )?.client
      if (!client) {
        throw new Error('Not connected')
      }
      respondOperation.interpret(
        await respondOperation.request(
          client,
          { requestId: card.id, ...response },
          { timeoutMs: 20_000 }
        )
      )
    },
    [byHost]
  )

  return { open, respond }
}
