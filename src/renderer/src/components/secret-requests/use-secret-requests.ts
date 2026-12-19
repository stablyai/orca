import { useEffect, useMemo, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  SecretRequestsFrame,
  type SecretRequestCard
} from '../../../../shared/secret-requests/secret-request-contract'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const RETRY_MS = 5_000

export type HostedSecretRequest = {
  card: SecretRequestCard
  target: RuntimeClientTarget
  /** The server's name; null on this computer. */
  hostName: string | null
}

type Host = { key: string; target: RuntimeClientTarget; hostName: string | null }

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/** One host's stream, reopened after it ends; an older host without the method stays quiet. */
function watchHost(host: Host, onCards: (cards: readonly SecretRequestCard[]) => void): () => void {
  let stopped = false
  let close: (() => void) | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  const open = (): void => {
    let lost = false
    const lose = (error?: unknown): void => {
      if (stopped || lost) {
        return
      }
      lost = true
      close?.()
      close = undefined
      onCards([])
      const code = errorCode(error)
      if (code !== 'method_not_found' && code !== 'forbidden') {
        retry = setTimeout(open, RETRY_MS)
      }
    }
    void subscribeRuntimeRpc(
      host.target,
      'secretRequests.subscribe',
      {},
      {
        onEvent: (value) => {
          const frame = SecretRequestsFrame.safeParse(value)
          if (stopped || lost || !frame.success) {
            return
          }
          if (frame.data.type === 'snapshot') {
            onCards(frame.data.requests)
          } else {
            lose()
          }
        },
        onError: lose,
        onClose: lose
      }
    ).then((handle) => {
      if (stopped || lost) {
        handle.unsubscribe()
      } else {
        close = handle.unsubscribe
      }
    }, lose)
  }
  open()
  return () => {
    stopped = true
    clearTimeout(retry)
    close?.()
  }
}

export function useSecretRequests(): readonly HostedSecretRequest[] {
  const environments = useAppStoreKey('runtimeEnvironments')
  const hosts = useMemo<Host[]>(
    () => [
      { key: 'local', target: { kind: 'local' }, hostName: null },
      ...environments.map((environment) => ({
        key: `environment:${environment.id}`,
        target: { kind: 'environment', environmentId: environment.id } as const,
        hostName: environment.name
      }))
    ],
    [environments]
  )
  const [byHost, setByHost] = useState<ReadonlyMap<string, readonly SecretRequestCard[]>>(
    () => new Map()
  )

  useEffect(() => {
    const stops = hosts.map((host) =>
      watchHost(host, (cards) =>
        setByHost((current) => {
          const next = new Map(current)
          if (cards.length === 0) {
            next.delete(host.key)
          } else {
            next.set(host.key, cards)
          }
          return next
        })
      )
    )
    return () => {
      stops.forEach((stop) => stop())
      setByHost(new Map())
    }
  }, [hosts])

  return useMemo(
    () =>
      hosts
        .flatMap((host) =>
          (byHost.get(host.key) ?? []).map((card) => ({
            card,
            target: host.target,
            hostName: host.hostName
          }))
        )
        .sort((a, b) => a.card.createdAt - b.card.createdAt),
    [byHost, hosts]
  )
}

export function respondToSecretRequest(
  request: HostedSecretRequest,
  response: { decision: 'provide'; value: string } | { decision: 'decline' }
): Promise<unknown> {
  return callRuntimeRpc(request.target, 'secretRequests.respond', {
    requestId: request.card.id,
    ...response
  })
}
