import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { useTranslate } from '@/i18n/use-translate'
import { toastQueuedMoveFailures } from './queued-move-failure-toast'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { FleetSnapshot } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

const LOCAL: RuntimeClientTarget = { kind: 'local' }
/** The error value for an answer this client cannot read; the page words it. */
export const FLEET_SNAPSHOT_UNREADABLE = 'unreadable'
/** A burst of stream frames reads the snapshot once. */
const READ_THROTTLE_MS = 1_000
const RESUBSCRIBE_MS = 5_000

const Sections = lazyZodSchema(() =>
  z.object({
    at: z.string(),
    coordinator: z.object({ mode: z.string() }).passthrough(),
    hosts: z.object({ items: z.array(z.unknown()) }).passthrough(),
    pools: z.object({ items: z.array(z.unknown()) }).passthrough(),
    projects: z.object({ items: z.array(z.unknown()) }).passthrough(),
    events: z.object({ items: z.array(z.unknown()) }).passthrough()
  })
)

/** The coordinator's own contract; only its outer shape is checked here. */
export function readFleetSnapshot(value: unknown): FleetSnapshot | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same Orca's fleetSnapshot answer, its sections checked as arrays above.
  return Sections.safeParse(value).success ? (value as FleetSnapshot) : null
}

export type FleetDashboardState = {
  snapshot: FleetSnapshot | null
  error: string | null
  refreshing: boolean
  /** Re-reads the snapshot now (stored state only). */
  reload: () => void
  /** Asks every host for fresh facts (rate-limited on the coordinator), then re-reads. */
  refresh: () => Promise<void>
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String(error.message)
  }
  return String(error)
}

/** The Fleet page's data: one snapshot, re-read when the coordinator's stream says it changed.
 *  Not live, it reads once (and on refresh) and keeps no subscription open. */
export function useFleetDashboard(
  target: RuntimeClientTarget = LOCAL,
  live = true
): FleetDashboardState {
  const [snapshot, setSnapshot] = useState<FleetSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const reading = useRef(false)
  const again = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)
  const t = useTranslate()
  const tRef = useRef(t)
  useEffect(() => {
    tRef.current = t
  }, [t])

  const read = useCallback(async () => {
    if (reading.current) {
      again.current = true
      return
    }
    reading.current = true
    try {
      const next = readFleetSnapshot(
        await callRuntimeRpc(target, 'orchestration.fleetSnapshot', {})
      )
      if (alive.current) {
        setSnapshot(next)
        setError(next ? null : FLEET_SNAPSHOT_UNREADABLE)
      }
    } catch (failure) {
      if (alive.current) {
        setError(errorText(failure))
      }
    } finally {
      reading.current = false
      if (again.current && alive.current) {
        again.current = false
        void read()
      }
    }
  }, [target])

  const reload = useCallback(() => {
    if (timer.current) {
      return
    }
    timer.current = setTimeout(() => {
      timer.current = null
      void read()
    }, READ_THROTTLE_MS)
  }, [read])

  useEffect(() => {
    alive.current = true
    let stop: (() => void) | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    const open = (): void => {
      const lost = (): void => {
        stop = null
        if (alive.current && !retry) {
          retry = setTimeout(() => {
            retry = null
            open()
          }, RESUBSCRIBE_MS)
        }
      }
      void subscribeRuntimeRpc(
        target,
        'orchestration.fleetSubscribe',
        {},
        {
          onEvent: (message) => {
            toastQueuedMoveFailures(tRef.current, message)
            reload()
          },
          onError: lost,
          onClose: lost
        }
      ).then((handle) => {
        if (alive.current) {
          stop = handle.unsubscribe
        } else {
          handle.unsubscribe()
        }
      }, lost)
    }
    void read()
    if (live) {
      open()
    }
    return () => {
      alive.current = false
      stop?.()
      if (retry) {
        clearTimeout(retry)
      }
      if (timer.current) {
        clearTimeout(timer.current)
        timer.current = null
      }
    }
  }, [live, read, reload, target])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await callRuntimeRpc(target, 'orchestration.fleetRefresh', {})
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setRefreshing(false)
      void read()
    }
  }, [read, target])

  return { snapshot, error, refreshing, reload, refresh }
}
