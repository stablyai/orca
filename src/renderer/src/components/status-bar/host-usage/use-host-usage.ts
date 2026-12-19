import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { readHostUsage, type HostUsageReading } from './host-usage-reading'

const LOCAL_POLL_MS = 10_000
const REMOTE_POLL_MS = 30_000
/** A host that answers without capacity (older or non-fleet) is asked again this rarely, or on reconnect. */
const NO_FACTS_BACKOFF_MS = 10 * 60_000
const STATUS_TIMEOUT_MS = 5_000

type HostUsageState = { key: string | null; reading: HostUsageReading | null }

function targetKey(target: RuntimeClientTarget): string {
  return target.kind === 'environment' ? `environment:${target.environmentId}` : 'local'
}

/**
 * The host's reported capacity, re-read while the window is visible; pass a memoized target.
 * A change of `contactKey` (the host reconnected) re-reads at once and ends a back-off.
 */
export function useHostUsage(
  target: RuntimeClientTarget | null,
  contactKey: string
): HostUsageReading | null {
  const key = target ? targetKey(target) : null
  const [state, setState] = useState<HostUsageState>({ key: null, reading: null })

  useEffect(() => {
    if (!target || key === null) {
      return
    }
    let cancelled = false
    let inFlight = false
    let skipUntil = 0
    const read = (): void => {
      // Why: a slow host must not stack reads; a host without facts is left alone during its back-off.
      if (inFlight || Date.now() < skipUntil) {
        return
      }
      inFlight = true
      callRuntimeRpc<unknown>(
        target,
        'status.get',
        { resources: true },
        {
          timeoutMs: STATUS_TIMEOUT_MS,
          background: true,
          suppressFeatureInteraction: true,
          reuseRecentCompatibilityFailure: true
        }
      )
        .then(
          (status) => {
            const reading = readHostUsage(status)
            skipUntil = reading ? 0 : Date.now() + NO_FACTS_BACKOFF_MS
            return reading
          },
          // An unreachable host shows nothing rather than stale numbers.
          () => null
        )
        .then((reading) => {
          inFlight = false
          if (!cancelled) {
            setState({ key, reading })
          }
        })
    }
    const stop = installWindowVisibilityInterval({
      run: read,
      intervalMs: target.kind === 'environment' ? REMOTE_POLL_MS : LOCAL_POLL_MS,
      jitterOnVisible: true,
      slowWhileUnfocused: true
    })
    return () => {
      cancelled = true
      stop()
    }
  }, [key, target, contactKey])

  return state.key === key ? state.reading : null
}
