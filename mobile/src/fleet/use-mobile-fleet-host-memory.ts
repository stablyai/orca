import { useCallback, useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import { useNow } from '../hooks/use-now'
import type { WorktreeMemory } from '../../../src/shared/diagnostics/process-stats-types'
import { parseMemorySnapshotWorktrees } from '../../../src/shared/diagnostics/memory-snapshot-worktrees-parse'
import { fleetHostMemoryRead, hostOwnMemoryRead } from './fleet-operations'
import { errorMessage } from '../../../src/shared/errors/error-message'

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
  /** Not asked: the phone or the coordinator has no connection to it. */
  | { kind: 'offline' }

/** How a host's usage is read: one fleet host through its coordinator, or the paired computer's own. */
export type HostMemoryRead = { route: 'fleet'; host: string } | { route: 'own' }

export type HostMemoryTarget = { key: string; read: HostMemoryRead }

const LOADING: FleetHostMemoryState = { kind: 'loading' }

async function readHostMemory(
  client: RpcClient,
  read: HostMemoryRead
): Promise<FleetHostMemoryState> {
  try {
    const reply =
      read.route === 'fleet'
        ? fleetHostMemoryRead.interpret(
            await fleetHostMemoryRead.request(client, { host: read.host })
          )
        : hostOwnMemoryRead.interpret(await hostOwnMemoryRead.request(client))
    const worktrees = parseMemorySnapshotWorktrees(reply)
    return worktrees ? { kind: 'sampled', worktrees } : { kind: 'old' }
  } catch (failure) {
    return failure instanceof RpcRefusedError &&
      isMobileMethodUnavailableError(failure.code, failure.message)
      ? { kind: 'old' }
      : { kind: 'error', message: errorMessage(failure) }
  }
}

function targetsKey(targets: readonly HostMemoryTarget[]): string {
  return targets
    .map((t) => `${t.key}=${t.read.route === 'fleet' ? `fleet:${t.read.host}` : 'own'}`)
    .join('|')
}

/** Several hosts' usage by workspace through one paired computer; re-read every 30 s while shown. */
export function useMobileHostsMemory(
  client: RpcClient | null,
  targets: readonly HostMemoryTarget[]
) {
  // Kept per host, so another host's answer never shows while the new one loads.
  const [states, setStates] = useState<Readonly<Record<string, FleetHostMemoryState>>>({})
  const [refreshing, setRefreshing] = useState(false)
  const key = targetsKey(targets)
  const tick = useNow(HOST_MEMORY_REFRESH_MS, key !== '')
  const latest = useRef(targets)
  useEffect(() => {
    latest.current = targets
  })
  const seq = useRef(new Map<string, number>())

  // Keyed on the hosts asked, not the list's identity: a coordinator snapshot re-lists them often.
  const read = useCallback(async () => {
    if (!client || key === '') {
      return
    }
    await Promise.all(
      latest.current.map(async (target) => {
        const mine = (seq.current.get(target.key) ?? 0) + 1
        seq.current.set(target.key, mine)
        const next = await readHostMemory(client, target.read)
        if (seq.current.get(target.key) === mine) {
          setStates((prev) => ({ ...prev, [target.key]: next }))
        }
      })
    )
  }, [client, key])

  useEffect(() => {
    void read()
  }, [read, tick])

  // A host no longer asked (gone offline, or closed) forgets its reading, so it never returns stale.
  useEffect(() => {
    const asked = new Set(latest.current.map((target) => target.key))
    setStates((prev) =>
      Object.keys(prev).every((k) => asked.has(k))
        ? prev
        : Object.fromEntries(Object.entries(prev).filter(([k]) => asked.has(k)))
    )
  }, [key])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await read()
    } finally {
      setRefreshing(false)
    }
  }, [read])

  const stateOf = useCallback(
    (targetKey: string): FleetHostMemoryState => states[targetKey] ?? LOADING,
    [states]
  )
  return { stateOf, refreshing, refresh }
}

/** One fleet host's usage by workspace; re-read every 30 s while shown. The screen sorts it. */
export function useMobileFleetHostMemory(client: RpcClient | null, host: string | null) {
  const { stateOf, refreshing, refresh } = useMobileHostsMemory(
    client,
    host === null ? [] : [{ key: host, read: { route: 'fleet', host } }]
  )
  return { state: host === null ? LOADING : stateOf(host), refreshing, refresh }
}
