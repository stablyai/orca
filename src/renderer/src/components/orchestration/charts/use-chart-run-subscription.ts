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

type StoredSnapshotEntry = {
  envKey: string
  runId: string
  snapshot: ChartRunSnapshot | null
}

function targetKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : target.environmentId
}

function extractRpcErrorCode(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
    ? err.code
    : undefined
}

function extractRpcErrorMessage(err: unknown, fallback: string): string {
  return err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
    ? err.message
    : err instanceof Error
      ? err.message
      : fallback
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
  const envKey = targetKey(target)
  const [stored, setStored] = useState<StoredSnapshotEntry>(() => ({
    envKey,
    runId: runId ?? '',
    snapshot: initialSnapshot && initialSnapshot.runId === runId ? initialSnapshot : null
  }))
  const [loadingState, setLoadingState] = useState<{ key: string; loading: boolean }>({
    key: '',
    loading: false
  })
  const [errorState, setErrorState] = useState<{ key: string; error: string | null }>({
    key: '',
    error: null
  })
  const scopeKey = `${envKey}:${runId ?? ''}`

  useEffect(() => {
    if (!enabled || !runId) {
      return
    }
    let disposed = false
    let stoppedPermanently = false
    let unsubscribe: (() => void) | undefined
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const effectiveTarget: RuntimeClientTarget =
      envKey === 'local' ? { kind: 'local' } : { kind: 'environment', environmentId: envKey }

    const cleanupAttempt = () => {
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer)
        retryTimer = undefined
      }
      unsubscribe?.()
      unsubscribe = undefined
    }

    const markMissing = (message: string) => {
      stoppedPermanently = true
      cleanupAttempt()
      setStored({ envKey, runId, snapshot: null })
      setLoadingState({ key: scopeKey, loading: false })
      setErrorState({ key: scopeKey, error: message })
    }

    const connect = () => {
      if (disposed || stoppedPermanently) {
        return
      }
      cleanupAttempt()
      void rpcReadChartRun(effectiveTarget, runId)
        .then((res) => {
          if (disposed || stoppedPermanently) {
            return
          }
          setStored({ envKey, runId, snapshot: res.snapshot })
          setLoadingState({ key: scopeKey, loading: false })
          setErrorState({ key: scopeKey, error: null })
        })
        .catch((err: unknown) => {
          if (disposed || stoppedPermanently) {
            return
          }
          if (extractRpcErrorCode(err) === 'not_found') {
            markMissing(extractRpcErrorMessage(err, `Chart run "${runId}" was not found.`))
          }
        })

      void subscribeRuntimeRpc(
        effectiveTarget,
        'orchestration.chartRunSubscribe',
        { runId },
        {
          onEvent: (raw) => {
            if (disposed || stoppedPermanently || !raw || typeof raw !== 'object') {
              return
            }
            if ('type' in raw && raw.type === 'end') {
              markMissing('Chart run is no longer available.')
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
              setStored({ envKey, runId, snapshot: raw.snapshot as ChartRunSnapshot })
              setLoadingState({ key: scopeKey, loading: false })
              setErrorState({ key: scopeKey, error: null })
            }
          },
          onError: (err) => {
            if (disposed || stoppedPermanently) {
              return
            }
            const code = extractRpcErrorCode(err)
            const msg = extractRpcErrorMessage(err, 'Live chart stream disconnected.')
            if (code === 'not_found') {
              markMissing(msg)
              return
            }
            setLoadingState({ key: scopeKey, loading: false })
            setErrorState({ key: scopeKey, error: msg })
            if (code !== 'method_not_found' && code !== 'forbidden') {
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
          if (disposed || stoppedPermanently) {
            handle.unsubscribe()
            return
          }
          unsubscribe = handle.unsubscribe
        })
        .catch((err) => {
          if (disposed || stoppedPermanently) {
            return
          }
          setLoadingState({ key: scopeKey, loading: false })
          setErrorState({ key: scopeKey, error: extractRpcErrorMessage(err, String(err)) })
        })
    }

    connect()

    return () => {
      disposed = true
      cleanupAttempt()
    }
  }, [enabled, envKey, runId, scopeKey])

  const snapshot =
    stored.envKey === envKey && stored.runId === (runId ?? '')
      ? stored.snapshot
      : initialSnapshot && initialSnapshot.runId === runId
        ? initialSnapshot
        : null
  const error = errorState.key === scopeKey ? errorState.error : null
  const loading =
    Boolean(enabled && runId) &&
    !error &&
    (loadingState.key === scopeKey ? loadingState.loading : snapshot === null)

  return { snapshot, loading, error }
}
