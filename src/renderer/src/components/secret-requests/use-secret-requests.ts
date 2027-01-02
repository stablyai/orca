import { useEffect, useMemo, useRef, useState } from 'react'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  SecretRequestsFrame,
  type SecretRequestCard
} from '#shared/secret-requests/secret-request-contract'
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

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/** One host's stream, reopened after it ends; an older host without the method stays quiet. */
function watchHost(
  target: RuntimeClientTarget,
  onCards: (cards: readonly SecretRequestCard[]) => void
): () => void {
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
      if (!isMethodMissing(error, HOSTS_BEFORE.v1_4_327) && errorCode(error) !== 'forbidden') {
        retry = setTimeout(open, RETRY_MS)
      }
    }
    void subscribeRuntimeRpc(
      target,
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

const LOCAL = 'local'

function targetOf(host: string): RuntimeClientTarget {
  return host === LOCAL ? { kind: 'local' } : { kind: 'environment', environmentId: host }
}

export function useSecretRequests(): readonly HostedSecretRequest[] {
  const environments = useAppStoreKey('runtimeEnvironments')
  // Only the host set restarts streams, so renaming or editing another server keeps typed cards.
  const hostKey = [LOCAL, ...environments.map((environment) => environment.id)].join('\n')
  const [byHost, setByHost] = useState<ReadonlyMap<string, readonly SecretRequestCard[]>>(
    () => new Map()
  )
  const watching = useRef(new Map<string, () => void>())

  useEffect(() => {
    const hosts = new Set(hostKey.split('\n'))
    const setCards = (host: string, cards: readonly SecretRequestCard[]): void =>
      setByHost((current) => {
        if (cards.length === 0 && !current.has(host)) {
          return current
        }
        const next = new Map(current)
        if (cards.length === 0) {
          next.delete(host)
        } else {
          next.set(host, cards)
        }
        return next
      })
    for (const [host, stop] of watching.current) {
      if (!hosts.has(host)) {
        stop()
        watching.current.delete(host)
        setCards(host, [])
      }
    }
    for (const host of hosts) {
      if (!watching.current.has(host)) {
        watching.current.set(
          host,
          watchHost(targetOf(host), (cards) => setCards(host, cards))
        )
      }
    }
  }, [hostKey])

  useEffect(() => {
    const current = watching.current
    return () => {
      current.forEach((stop) => stop())
      current.clear()
    }
  }, [])

  return useMemo(() => {
    const names = new Map(environments.map((environment) => [environment.id, environment.name]))
    return [...byHost]
      .flatMap(([host, cards]) =>
        cards.map((card) => ({
          card,
          target: targetOf(host),
          hostName: host === LOCAL ? null : (names.get(host) ?? null)
        }))
      )
      .sort((a, b) => a.card.createdAt - b.card.createdAt)
  }, [byHost, environments])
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
