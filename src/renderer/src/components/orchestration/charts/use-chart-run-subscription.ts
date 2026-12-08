import { useEffect, useState } from 'react'
import type { ChartRunSnapshot } from '../../../../../shared/orchestration/charts/chart-live-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { rpcReadChartRun } from './chart-rpc-client'

const RETRY_DELAY_MS = 5_000

type UseChartRunSubscriptionResult = {
  snapshot: ChartRunSnapshot | null
  loading: boolean
  error: string | null
}

function targetKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : target.environmentId
}

export function useChartRunSubscription({
  enabled,
  target,
  runId,
  initialSnapshot = null
}: {
  enabled: boolean
  target: RuntimeClientTarget
  runId: string | null
  initialSnapshot?: ChartRunSnapshot | null
}): UseChartRunSubscriptionResult {
  const [snapshot, setSnapshot] = useState<ChartRunSnapshot | null>(initialSnapshot)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const envKey = targetKey(target)

  useEffect(() => {
    if (initialSnapshot) {
      setSnapshot(initialSnapshot)
    }
  }, [initialSnapshot])

  useEffect(() => {
    if (!enabled || !runId) {
      setLoading(false)
      return
    }
    let disposed = false
    let unsubscribe: (() => void) | undefined
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const effectiveTarget: RuntimeClientTarget =
      envKey === 'local' ? { kind: 'local' } : { kind: 'environment', environmentId: envKey }
    setLoading(true)
    setError(null)

    const connect = () => {
      if (disposed) {
        return
      }
      void rpcReadChartRun(effectiveTarget, runId)
        .then((res) => {
          if (!disposed) {
            setSnapshot(res.snapshot)
            setLoading(false)
          }
        })
        .catch(() => {
          // Subscription frame or error handler reports persistent stream failures.
        })

      void subscribeRuntimeRpc(
        effectiveTarget,
        'orchestration.chartRunSubscribe',
        { runId },
        {
          onEvent: (raw) => {
            if (disposed || !raw || typeof raw !== 'object') {
              return
            }
            if (
              'type' in raw &&
              raw.type === 'snapshot' &&
              'snapshot' in raw &&
              raw.snapshot &&
              typeof raw.snapshot === 'object'
            ) {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RPC stream frame 'snapshot' payload is emitted by chart-run-events with ChartRunSnapshot shape.
              setSnapshot(raw.snapshot as ChartRunSnapshot)
              setLoading(false)
              setError(null)
            }
          },
          onError: (err) => {
            if (disposed) {
              return
            }
            setLoading(false)
            const msg =
              err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
                ? err.message
                : 'Live chart stream disconnected.'
            setError(msg)
            const code =
              err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
                ? err.code
                : undefined
            if (code !== 'method_not_found' && code !== 'forbidden' && code !== 'not_found') {
              retryTimer = setTimeout(connect, RETRY_DELAY_MS)
            }
          },
          onClose: () => {
            if (!disposed) {
              unsubscribe = undefined
            }
          }
        }
      )
        .then((handle) => {
          if (disposed) {
            handle.unsubscribe()
            return
          }
          unsubscribe = handle.unsubscribe
        })
        .catch((err) => {
          if (disposed) {
            return
          }
          setLoading(false)
          setError(err instanceof Error ? err.message : String(err))
        })
    }

    connect()

    return () => {
      disposed = true
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer)
      }
      unsubscribe?.()
      unsubscribe = undefined
    }
  }, [enabled, envKey, runId])

  return { snapshot, loading, error }
}
