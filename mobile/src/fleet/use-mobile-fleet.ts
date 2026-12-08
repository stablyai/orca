import { useCallback, useEffect, useRef, useState } from 'react'
import * as z from 'zod'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  FLEET_FEATURE_OFF_CODE,
  type FleetSnapshot
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import { fleetRefresh, fleetSnapshotRead } from './fleet-operations'

/** The coordinator's owner turned the Fleet page off. */
export const FLEET_FEATURE_OFF = FLEET_FEATURE_OFF_CODE

/** A burst of stream frames reads the snapshot once. */
const READ_THROTTLE_MS = 1_000
const RESUBSCRIBE_MS = 5_000

const Sections = z.object({
  at: z.string(),
  coordinator: z.object({ mode: z.string() }).passthrough(),
  hosts: z.object({ items: z.array(z.unknown()) }).passthrough(),
  pools: z.object({ items: z.array(z.unknown()) }).passthrough(),
  projects: z.object({ items: z.array(z.unknown()) }).passthrough(),
  events: z.object({ items: z.array(z.unknown()) }).passthrough()
})

/** The coordinator's own contract; only its outer shape is checked here. */
function readFleetSnapshot(value: unknown): FleetSnapshot | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paired coordinator's fleetSnapshot answer, its sections checked as arrays above.
  return Sections.safeParse(value).success ? (value as FleetSnapshot) : null
}

export type MobileFleetState = {
  snapshot: FleetSnapshot | null
  /** null: fine; 'unreadable': an answer this build can't read; FLEET_FEATURE_OFF; else the coordinator's message. */
  error: string | null
  refreshing: boolean
  reload: () => void
  refresh: () => Promise<void>
}

function messageOf(error: unknown): string {
  if (error instanceof RpcRefusedError && error.code === FLEET_FEATURE_OFF) {
    return FLEET_FEATURE_OFF
  }
  return error instanceof Error ? error.message : String(error)
}

/** The Fleet screen's data from the paired coordinator: one snapshot, re-read when its stream moves. */
export function useMobileFleet(
  client: RpcClient | null,
  connected: boolean,
  /** Each stream frame, for what the screen tells at once (a queued move that did not run). */
  onFrame?: (frame: unknown) => void
): MobileFleetState {
  const [snapshot, setSnapshot] = useState<FleetSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const reading = useRef(false)
  const again = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)
  const frameRef = useRef(onFrame)
  useEffect(() => {
    frameRef.current = onFrame
  }, [onFrame])

  const read = useCallback(async () => {
    if (!client) {
      return
    }
    if (reading.current) {
      again.current = true
      return
    }
    reading.current = true
    try {
      const next = readFleetSnapshot(
        fleetSnapshotRead.interpret(await fleetSnapshotRead.request(client, {}))
      )
      if (alive.current) {
        setSnapshot(next)
        setError(next ? null : 'unreadable')
      }
    } catch (failure) {
      if (alive.current) {
        setError(messageOf(failure))
      }
    } finally {
      reading.current = false
      if (again.current && alive.current) {
        again.current = false
        void read()
      }
    }
  }, [client])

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
    if (!client || !connected) {
      return
    }
    let retry: ReturnType<typeof setTimeout> | undefined
    void read()
    const stop = client.subscribe('orchestration.fleetSubscribe', {}, (raw) => {
      if (typeof raw === 'object' && raw !== null && 'type' in raw) {
        if (raw.type === 'end' || raw.type === 'error') {
          if (retry === undefined) {
            retry = setTimeout(() => setAttempt((n) => n + 1), RESUBSCRIBE_MS)
          }
          return
        }
      }
      frameRef.current?.(raw)
      reload()
    })
    return () => {
      alive.current = false
      clearTimeout(retry)
      stop()
      if (timer.current) {
        clearTimeout(timer.current)
        timer.current = null
      }
    }
  }, [attempt, client, connected, read, reload])

  const refresh = useCallback(async () => {
    if (!client) {
      return
    }
    setRefreshing(true)
    try {
      fleetRefresh.interpret(await fleetRefresh.request(client, {}))
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setRefreshing(false)
      void read()
    }
  }, [client, read])

  return { snapshot, error, refreshing, reload, refresh }
}
