import { useCallback, useEffect, useState } from 'react'
import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import {
  SecretRequestsFrame,
  type SecretRequestCard
} from '../../../src/shared/secret-requests/secret-request-contract'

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

export function useMobileSecretRequests(
  client: RpcClient | null,
  connState: ConnectionState
): {
  open: readonly SecretRequestCard[]
  respond: (card: SecretRequestCard, response: MobileSecretResponse) => Promise<void>
} {
  const [open, setOpen] = useState<readonly SecretRequestCard[]>(NONE)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    setOpen(NONE)
    if (!client || connState !== 'connected') {
      return
    }
    let retry: ReturnType<typeof setTimeout> | undefined
    const scheduleRetry = (): void => {
      setOpen(NONE)
      if (retry === undefined) {
        retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS)
      }
    }
    const stop = client.subscribe('secretRequests.subscribe', {}, (raw) => {
      const streamError = StreamErrorFrame.safeParse(raw)
      if (streamError.success) {
        // An older host has no such requests to show.
        const code = streamError.data.error?.code
        if (code !== 'method_not_found' && code !== 'forbidden') {
          scheduleRetry()
        } else {
          setOpen(NONE)
        }
        return
      }
      const frame = SecretRequestsFrame.safeParse(raw)
      if (!frame.success) {
        return
      }
      if (frame.data.type === 'snapshot') {
        setOpen(frame.data.requests.length ? frame.data.requests : NONE)
      } else {
        scheduleRetry()
      }
    })
    return () => {
      clearTimeout(retry)
      stop()
    }
  }, [attempt, client, connState])

  const respond = useCallback(
    async (card: SecretRequestCard, response: MobileSecretResponse): Promise<void> => {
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
    [client]
  )

  return { open, respond }
}
