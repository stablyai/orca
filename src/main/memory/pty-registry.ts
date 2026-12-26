// Only local PTYs belong here; remote PIDs cannot be sampled by this host.
import { isTeammatePty } from '../runtime/terminal/records/pty-audience'
import type { ProcessMemoryMetric } from '#shared/diagnostics/process-stats-types'
import type { ProcIndex, ProcRow } from './process-index'

export type PtyRegistration = {
  ptyId: string
  worktreeId: string | null
  sessionId: string | null
  paneKey: string | null
  // Capture at spawn to avoid IPC lookups. Null means the tree cannot be attributed.
  pid: number | null
  /** From startup restore, before any pane mounted; only this machine's Resource Manager reads it. */
  restoredPaneKey?: string
}

/** The process was alive at `registeredAtMs`, so one created later holds a recycled PID. */
export type RegisteredPty = PtyRegistration & { registeredAtMs: number }

const registry = new Map<string, RegisteredPty & { footprintAfter: number }>()
type PtyMemorySample = { bytes: number; metric: ProcessMemoryMetric; collectedAt: number }
// A re-registered terminal must never inherit the previous process tree's sample.
const memoryByRegistration = new WeakMap<PtyRegistration, PtyMemorySample>()
// Kept on mutation so a per-tick "anything to sample?" check stays O(1).
let registeredWithPid = 0

export function registerPty(entry: PtyRegistration): void {
  // Re-registering keeps the entry's place: attribution of overlapping trees follows that order.
  const previous = registry.get(entry.ptyId)
  registeredWithPid += (entry.pid != null ? 1 : 0) - (previous?.pid != null ? 1 : 0)
  registry.set(entry.ptyId, {
    ...entry,
    registeredAtMs: Date.now(),
    footprintAfter: performance.now()
  })
}

export function unregisterPty(ptyId: string): void {
  const existing = registry.get(ptyId)
  if (existing && registry.delete(ptyId) && existing.pid != null) {
    registeredWithPid -= 1
  }
}

/** The shell PID a PTY published at spawn or adoption; null when its host published none. */
export function getRegisteredPtyPid(ptyId: string): number | null {
  return registry.get(ptyId)?.pid ?? null
}

export function recordPtyMemory(
  pty: PtyRegistration,
  bytes: number,
  rows: readonly ProcRow[],
  index: ProcIndex,
  now: number
): void {
  const current = registry.get(pty.ptyId)
  const first = rows[0]
  if (current !== pty || !first) {
    return
  }
  const metric = first.memoryMetric ?? index.memoryMetric
  if (first.memoryMetric && rows.some((row) => row.memoryMetric !== metric)) {
    return
  }
  // Baseline Typeperf counters cannot distinguish a reused parent PID.
  if (metric === 'working-set' && rows.some((row) => row.startTicks === undefined)) {
    return
  }
  let collectedAt = now
  if (metric === 'footprint') {
    const sample = index.footprintSample
    // Count each table once per registration, even if children exit while it is cached.
    if (!sample || sample.sampledAt <= current.footprintAfter) {
      return
    }
    current.footprintAfter = sample.sampledAt
    collectedAt = sample.collectedAt
  }
  memoryByRegistration.set(pty, { bytes, metric, collectedAt })
}

export function getRegisteredPtyMemory(ptyId: string): PtyMemorySample | undefined {
  const pty = registry.get(ptyId)
  return pty && memoryByRegistration.get(pty)
}

export function hasRegisteredPtyWithPid(): boolean {
  return registeredWithPid > 0
}

export function listRegisteredPtys(): RegisteredPty[] {
  return [...registry.values()]
}

/** The owner's terminals (`isOwnerPty`'s complement of a teammate's own), which the Resource
 *  Manager files under workspaces, and each teammate's own, which it groups by teammate. */
export function partitionRegisteredPtys(): {
  owner: PtyRegistration[]
  teammates: PtyRegistration[]
} {
  const owner: PtyRegistration[] = []
  const teammates: PtyRegistration[] = []
  for (const pty of registry.values()) {
    ;(isTeammatePty(pty.ptyId, pty) ? teammates : owner).push(pty)
  }
  return { owner, teammates }
}

export function registeredPtyCount(): number {
  return registry.size
}

export function countPtysWithoutPid(): number {
  return registry.size - registeredWithPid
}
