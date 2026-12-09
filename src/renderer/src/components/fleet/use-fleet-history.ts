import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  FLEET_HISTORY_DEFAULT_HOURS,
  FLEET_HISTORY_MAX_HOURS,
  FLEET_HISTORY_RUNTIME_CAPABILITY,
  type FleetHistory
} from '../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** History changes slowly: a burst of snapshot reads asks for it at most this often. */
const HISTORY_MIN_INTERVAL_MS = 15_000

const Shape = lazyZodSchema(() =>
  z
    .object({
      at: z.string(),
      since: z.string(),
      work: z.array(
        z.object({ dispatchId: z.string(), place: z.object({}).passthrough() }).passthrough()
      ),
      pods: z.array(z.object({ id: z.number(), pool: z.string() }).passthrough()),
      truncated: z.boolean()
    })
    .passthrough()
)

export function readFleetHistoryReply(value: unknown): FleetHistory | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same Orca's fleetHistory answer, its lists checked above.
  return Shape.safeParse(value).success ? (value as FleetHistory) : null
}

export type FleetHistoryState = {
  history: FleetHistory | null
  /** The window read now: the last day, or 7 days after Show more ran out. */
  hours: number
  showWeek: () => void
}

/** The coordinator's finished work and pod changes; re-read as the snapshot moves, throttled. */
export function useFleetHistory(
  target: RuntimeClientTarget,
  revision: string | null,
  enabled: boolean
): FleetHistoryState {
  const supported =
    useStructuredAgentSessionHostCapabilityState(target, FLEET_HISTORY_RUNTIME_CAPABILITY) ===
    'supported'
  // Tagged with its coordinator so a switch never shows the previous one's history.
  const [loaded, setLoaded] = useState<{ key: string; history: FleetHistory } | null>(null)
  const [hours, setHours] = useState(FLEET_HISTORY_DEFAULT_HOURS)
  const lastAt = useRef(0)
  const lastHours = useRef(hours)
  const key = target.kind === 'local' ? 'local' : `env:${target.environmentId}`
  const lastKey = useRef(key)
  const targetRef = useRef(target)
  useEffect(() => {
    targetRef.current = target
  }, [target])
  useEffect(() => {
    if (!supported || !enabled || revision === null) {
      return
    }
    let live = true
    const changed = lastHours.current !== hours || lastKey.current !== key
    const wait = changed ? 0 : Math.max(0, lastAt.current + HISTORY_MIN_INTERVAL_MS - Date.now())
    const timer = setTimeout(() => {
      lastAt.current = Date.now()
      lastHours.current = hours
      lastKey.current = key
      void callRuntimeRpc(
        targetRef.current,
        'orchestration.fleetHistory',
        { hours },
        { background: true }
      )
        .then((reply) => {
          const next = readFleetHistoryReply(reply)
          if (live && next) {
            setLoaded({ key, history: next })
          }
        })
        .catch((error: unknown) => {
          console.warn('[fleet] history read failed', error)
        })
    }, wait)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [enabled, hours, key, revision, supported])
  const showWeek = useCallback(() => setHours(FLEET_HISTORY_MAX_HOURS), [])
  return { history: supported && loaded?.key === key ? loaded.history : null, hours, showWeek }
}
