import { useEffect, useState } from 'react'
import * as z from 'zod'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useNow } from '../hooks/use-now'
import {
  FLEET_HOST_SAMPLE_EVERY_MS,
  type FleetHostResourceHistory
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import { fleetHostResourceHistoryRead } from './fleet-operations'
import { errorMessage } from '../../../src/shared/errors/error-message'

const num = z.number().nullable()
const Shape = z
  .object({
    everyMs: z.number(),
    samples: z.array(
      z
        .object({
          at: z.string(),
          cpuCount: num,
          load1: num,
          ramTotalMib: num,
          ramAvailableMib: num,
          diskFreeMib: num,
          diskTotalMib: num,
          workers: z.number(),
          maxWorkers: num
        })
        .passthrough()
    )
  })
  .passthrough()

export type HostResourceHistoryState =
  | { kind: 'loading' }
  | { kind: 'read'; history: FleetHostResourceHistory }
  | { kind: 'error'; message: string }
  /** It answered in a shape this app cannot read. */
  | { kind: 'unreadable' }

/** A fleet host's last hour through its coordinator; re-read each sample while shown. */
export function useMobileFleetHostResourceHistory(
  client: RpcClient | null,
  host: string | null
): HostResourceHistoryState {
  const [read, setRead] = useState<{ host: string | null; state: HostResourceHistoryState }>({
    host: null,
    state: { kind: 'loading' }
  })
  // Another host's answer never shows while this one loads.
  const state: HostResourceHistoryState = read.host === host ? read.state : { kind: 'loading' }
  const setState = (next: HostResourceHistoryState) => setRead({ host, state: next })
  const tick = useNow(FLEET_HOST_SAMPLE_EVERY_MS, client !== null && host !== null)
  useEffect(() => {
    if (!client || host === null) {
      return
    }
    let live = true
    fleetHostResourceHistoryRead
      .request(client, { host })
      .then((reply) => {
        const parsed = Shape.safeParse(fleetHostResourceHistoryRead.interpret(reply))
        if (live) {
          setState(parsed.success ? { kind: 'read', history: parsed.data } : { kind: 'unreadable' })
        }
      })
      .catch((error: unknown) => {
        if (live) {
          setState({
            kind: 'error',
            message: errorMessage(error)
          })
        }
      })
    return () => {
      live = false
    }
  }, [client, host, tick])
  return state
}
