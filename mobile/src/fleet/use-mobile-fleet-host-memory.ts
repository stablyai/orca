import { useCallback, useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import { useNow } from '../hooks/use-now'
import type { WorktreeMemory } from '../../../src/shared/diagnostics/process-stats-types'
import { parseMemorySnapshotWorktrees } from '../../../src/shared/diagnostics/memory-snapshot-worktrees-parse'
import { fleetHostMemoryRead } from './fleet-operations'

// Light: a person is looking; useNow stops it while the app or the screen is hidden.
const HOST_MEMORY_REFRESH_MS = 30_000

/** The host whose usage by workspace is open; `local` is this coordinator. */
export type FleetUsageHost = { id: string; name: string }

export type FleetHostMemoryState =
  | { kind: 'loading' }
  | { kind: 'sampled'; worktrees: WorktreeMemory[] }
  /** The host (or the coordinator in between) is too old to report usage by workspace. */
  | { kind: 'old' }
  | { kind: 'error'; message: string }

const LOADING: FleetHostMemoryState = { kind: 'loading' }

/** One fleet host's usage by workspace; re-read every 30 s while shown. The screen sorts it. */
export function useMobileFleetHostMemory(client: RpcClient | null, host: string | null) {
  // Kept with the host it is for, so another host's answer never shows while the new one loads.
  const [last, setRead] = useState<{ host: string | null; state: FleetHostMemoryState }>({
    host: null,
    state: LOADING
  })
  const [refreshing, setRefreshing] = useState(false)
  const tick = useNow(HOST_MEMORY_REFRESH_MS, host !== null)
  const seq = useRef(0)

  const read = useCallback(async () => {
    if (!client || host === null) {
      return
    }
    const mine = ++seq.current
    let next: FleetHostMemoryState
    try {
      const reply = fleetHostMemoryRead.interpret(
        await fleetHostMemoryRead.request(client, { host })
      )
      const worktrees = parseMemorySnapshotWorktrees(reply)
      next = worktrees ? { kind: 'sampled', worktrees } : { kind: 'old' }
    } catch (failure) {
      next =
        failure instanceof RpcRefusedError &&
        isMobileMethodUnavailableError(failure.code, failure.message)
          ? { kind: 'old' }
          : { kind: 'error', message: failure instanceof Error ? failure.message : String(failure) }
    }
    if (seq.current === mine) {
      setRead({ host, state: next })
    }
  }, [client, host])

  useEffect(() => {
    void read()
  }, [read, tick])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await read()
    } finally {
      setRefreshing(false)
    }
  }, [read])

  return { state: last.host === host ? last.state : LOADING, refreshing, refresh }
}
