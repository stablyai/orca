import { useCallback, useEffect, useRef, useState } from 'react'
import * as z from 'zod'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  FLEET_HISTORY_DEFAULT_HOURS,
  FLEET_HISTORY_MAX_HOURS,
  type FleetHistory
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-history-contract'
import { fleetHistoryRead } from './fleet-operations'

/** History changes slowly: a burst of snapshot reads asks for it at most this often. */
const HISTORY_MIN_INTERVAL_MS = 15_000

const Shape = z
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

function readFleetHistoryReply(value: unknown): FleetHistory | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paired coordinator's fleetHistory answer, its lists checked above.
  return Shape.safeParse(value).success ? (value as FleetHistory) : null
}

export type MobileFleetHistory = {
  history: FleetHistory | null
  hours: number
  showWeek: () => void
}

/** The paired coordinator's finished work and pod changes, re-read as its snapshot moves. */
export function useMobileFleetHistory(
  client: RpcClient | null,
  revision: string | null
): MobileFleetHistory {
  // Tagged with its client so another coordinator's history never shows.
  const [loaded, setLoaded] = useState<{ client: RpcClient; history: FleetHistory } | null>(null)
  const [hours, setHours] = useState(FLEET_HISTORY_DEFAULT_HOURS)
  const lastAt = useRef(0)
  const lastHours = useRef(hours)
  const lastClient = useRef(client)
  useEffect(() => {
    if (!client || revision === null) {
      return
    }
    let live = true
    const wait =
      lastHours.current !== hours || lastClient.current !== client
        ? 0
        : Math.max(0, lastAt.current + HISTORY_MIN_INTERVAL_MS - Date.now())
    const timer = setTimeout(() => {
      lastAt.current = Date.now()
      lastHours.current = hours
      lastClient.current = client
      fleetHistoryRead
        .request(client, { hours })
        .then((reply) => {
          const next = readFleetHistoryReply(fleetHistoryRead.interpret(reply))
          if (live && next) {
            setLoaded({ client, history: next })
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
  }, [client, hours, revision])
  const showWeek = useCallback(() => setHours(FLEET_HISTORY_MAX_HOURS), [])
  return { history: loaded && loaded.client === client ? loaded.history : null, hours, showWeek }
}
