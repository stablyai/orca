import { takePtySpawnRetirement } from '../../pty/rust-pty-host/rust-pty-spawn-retirement'
import type { PtySpawnResult } from '../pty/spawn-result'
import {
  pendingLocalPtySpawns,
  ptyIncarnations,
  ptyProcesses,
  ptyWslDistroById,
  type PendingLocalPtySpawn
} from './local-pty-provider-state'

const spawnReservations = new Map<string, Promise<unknown>>()
const pendingSpawnPromises = new Set<Promise<unknown>>()

/** A Windows shell receipt can arrive after another request reaches the same native spawn. */
export async function reserveLocalPtySpawn<T>(id: string, operation: () => Promise<T>): Promise<T> {
  const previous = spawnReservations.get(id)
  const pending = previous ? previous.catch(() => {}).then(operation) : operation()
  spawnReservations.set(id, pending)
  try {
    return await pending
  } finally {
    if (spawnReservations.get(id) === pending) {
      spawnReservations.delete(id)
    }
  }
}

/** Keep shutdown visible between awaits until the native process is registered. */
export async function runCancelableLocalPtySpawn<T>(
  id: string,
  operation: (throwIfCanceled: () => void, signal: AbortSignal) => Promise<T>
): Promise<T> {
  const cancellation = new AbortController()
  const pendingSpawn: PendingLocalPtySpawn = { cancellation }
  const pending = pendingLocalPtySpawns.get(id) ?? new Set()
  pending.add(pendingSpawn)
  pendingLocalPtySpawns.set(id, pending)
  const work = Promise.resolve().then(() => {
    cancellation.signal.throwIfAborted()
    return operation(() => cancellation.signal.throwIfAborted(), cancellation.signal)
  })
  pendingSpawnPromises.add(work)
  try {
    return await work
  } finally {
    pendingSpawnPromises.delete(work)
    pending.delete(pendingSpawn)
    if (pending.size === 0) {
      pendingLocalPtySpawns.delete(id)
    }
  }
}

export function cancelPendingLocalPtySpawns(id: string): void {
  const pending = pendingLocalPtySpawns.get(id)
  if (!pending) {
    return
  }
  for (const pendingSpawn of pending) {
    pendingSpawn.cancellation.abort(new Error(`PTY spawn canceled: ${id}`))
  }
}

export function cancelAllPendingLocalPtySpawns(): void {
  for (const id of pendingLocalPtySpawns.keys()) {
    cancelPendingLocalPtySpawns(id)
  }
}

// Capture disposal before shell fallback can replace the original Rust spawn error.
export function trackLocalPtySpawnRetirement(error: unknown): never {
  const retirement = takePtySpawnRetirement(error)
  if (retirement) {
    pendingSpawnPromises.add(retirement)
    const forget = () => pendingSpawnPromises.delete(retirement)
    void retirement.then(forget, forget)
  }
  throw error
}

export async function cancelAndDrainPendingLocalPtySpawns(): Promise<void> {
  cancelAllPendingLocalPtySpawns()
  // A rejected spawn can register its disposal while the first batch is settling.
  while (pendingSpawnPromises.size > 0) {
    await Promise.allSettled(pendingSpawnPromises)
  }
}

export function reattachLocalPty(id: string, cols: number, rows: number): PtySpawnResult | null {
  const existing = ptyProcesses.get(id)
  if (!existing) {
    return null
  }
  let resized = false
  try {
    existing.resize(cols, rows)
    resized = true
  } catch {
    /* Existing PTY may reject resize during teardown; still return the live handle. */
  }
  return {
    id,
    ...(ptyIncarnations.has(id) ? { incarnationId: ptyIncarnations.get(id) } : {}),
    pid: existing.pid,
    ...(ptyWslDistroById.has(id) ? { wslDistro: ptyWslDistroById.get(id) ?? null } : {}),
    isReattach: true,
    // This reattach actually resized the live PTY; daemon/relay attachment does not.
    ...(resized ? { attachedGrid: { cols, rows } } : {})
  }
}
