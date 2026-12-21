import {
  captureDescendantSnapshot,
  collectDescendantRows,
  hasUnambiguousStartIdentity,
  hasUnambiguousStartTime,
  readProcessTable,
  sendDescendantSignal,
  type SignalSender
} from '../pty/process-retirement/pty-descendant-termination'
import {
  terminateDescendantSnapshotWithVerdict,
  type DescendantTreeVerdict
} from '../pty/process-retirement/pty-descendant-exit-verification'
import type { ProcessTableReader } from '../pty/process-retirement/pty-descendant-fresh-table'
import { setTimeout as delay } from 'node:timers/promises'
import {
  providerGroupAbsent,
  sameProviderProcess,
  type ProviderGroupIdentity
} from './provider-group-orphan-guard'
import {
  PROCESS_ROW_TIMEOUT_MS,
  readPosixProcessRow,
  type ProviderProcessRow,
  type ProviderProcessRowReader,
  type ProcessRowRead
} from './provider-process-row-read'
import type { publishProviderOwnership } from './provider-ownership-journal'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { PROVIDER_OUTPUT_DRAIN_TIMEOUT_MS } from './provider-process-supervisor'

type Ownership = Awaited<ReturnType<typeof publishProviderOwnership>>
type StopKind = 'stdin' | 'stdin-end' | 'term' | 'reap' | 'owner-loss'
type CapState = {
  done: Promise<DescendantTreeVerdict | undefined>
  gate: PromiseWithResolvers<number | null>
}

export class ProviderFaultOwnership {
  task?: Promise<DescendantTreeVerdict | undefined>
  private cap?: CapState
  private pending = false
  private normalOutcome?: Promise<boolean>
  private readonly deferred = new Map<StopKind, () => void>()
  private flush(): void {
    this.pending = false
    const list = [...this.deferred.values()]
    this.deferred.clear()
    list.forEach((fn) => fn())
  }
  private startCap(pub: Promise<Ownership> | undefined, onCaptured?: () => void): CapState {
    if (!this.cap) {
      const gate = Promise.withResolvers<number | null>()
      const opts = { onCaptured, waitUntilSignal: gate.promise }
      const run = (r?: Ownership) =>
        r ? terminateProviderFaultDescendants(r.identity, opts) : (onCaptured?.(), undefined)
      const done = Promise.resolve(pub)
        .then(run)
        .catch(() => (onCaptured?.(), 'unverifiable' as const))
      this.cap = { done, gate }
    }
    return this.cap
  }
  terminate(pub: Promise<Ownership> | undefined, signalDelayMs = 0) {
    const cap = this.startCap(pub)
    cap.gate.resolve(signalDelayMs)
    return (this.task ??= cap.done)
  }
  finish() {
    this.cap?.gate.resolve(null)
    return this.task
  }
  stopAfterCapture(
    pub: Promise<Ownership> | undefined,
    stop: () => void,
    normalOutcome?: Promise<boolean>,
    signalDelayMs = 0
  ): void {
    if (!this.task) {
      this.pending = true
      // Only completion-first capture can be superseded by a later valid outcome.
      this.normalOutcome = normalOutcome
      this.task = this.terminate(pub, signalDelayMs).finally(() => this.flush())
    }
    this.stop('owner-loss', stop)
  }
  /** Only an attempted capture can fail; normal exit never claims detached tools. */
  async descendantsCleaned(): Promise<boolean> {
    const verdict = await this.task
    return (
      verdict === undefined ||
      verdict === 'exited' ||
      (this.normalOutcome !== undefined &&
        (await withTimeout(this.normalOutcome, PROVIDER_OUTPUT_DRAIN_TIMEOUT_MS, false)))
    )
  }

  /** Coalesce destructive requests while the one bounded fault task owns the last anchor. */
  deferStop(kind: StopKind, stop: () => void, ownership?: Promise<Ownership>): boolean {
    if (!this.pending && ownership && !this.cap) {
      this.pending = true
      this.startCap(ownership, () => void (!this.task && this.flush()))
    }
    if (!this.pending) {
      return false
    }
    this.deferred.set(kind, stop)
    return true
  }

  stop(kind: 'stdin' | 'owner-loss', stop: () => void): void {
    if (!this.deferStop(kind, stop)) {
      stop()
    }
  }
}

type FaultOwnershipDeps = {
  readTable?: ProcessTableReader
  readProcessRow?: ProviderProcessRowReader
  sendSignal?: SignalSender
  signalDelayMs?: number
  onCaptured?: () => void
  waitUntilSignal?: Promise<number | null>
}

/** Capture while P still owns its children; fd6 EOF alone does not reserve its PID. */
export async function terminateProviderFaultDescendants(
  identity: ProviderGroupIdentity,
  deps: FaultOwnershipDeps = {}
): Promise<DescendantTreeVerdict> {
  const expected = identity.leader
  const readRow = deps.readProcessRow ?? readPosixProcessRow
  const readTable = deps.readTable ?? readProcessTable
  let rootRetired = false
  let readSequence = 0
  let ownedPids: ReadonlySet<number> = new Set()
  const matchesRoot = (row: ProcessRowRead, capturedAtMs: number): boolean =>
    row !== null &&
    row !== 'unverifiable' &&
    sameProviderProcess(expected, row) &&
    (expected.startResolution !== 'second' ||
      hasUnambiguousStartTime(expected.startedAt, capturedAtMs))
  const ownedTable: ProcessTableReader = async (timeoutMs) => {
    const sequence = ++readSequence
    const before = rootRetired ? null : await readRow(expected.pid, expected.startResolution)
    if (before === 'unverifiable') {
      throw new Error('Provider ownership is unreadable')
    }
    if (sequence === 1 && !matchesRoot(before, Date.now())) {
      return { rows: [], capturedAtMs: Date.now() }
    }
    const capture = await readTable(timeoutMs)
    const roots = capture.rows.filter((row) => row.pid === expected.pid)
    const root = roots.length === 1 ? roots[0] : undefined
    const after = rootRetired ? null : await readRow(expected.pid, expected.startResolution)
    if (after === 'unverifiable') {
      throw new Error('Provider ownership is unreadable')
    }
    const expectedStart =
      expected.startResolution === 'microsecond'
        ? Number(expected.startedAt.split(':')[1]) * 1_000
        : Date.parse(expected.startedAt)
    const matchesTable =
      root?.pgid === identity.pgid &&
      Number.isFinite(Date.parse(root.startedAt)) &&
      (expected.startResolution === 'clock-tick' ||
        Math.floor(Date.parse(root.startedAt) / 1_000) === Math.floor(expectedStart / 1_000))
    if (
      !matchesRoot(before, capture.capturedAtMs) ||
      !matchesRoot(after, capture.capturedAtMs) ||
      !matchesTable
    ) {
      rootRetired = true
      // Retained descendants remain usable; a recycled root can never re-authorize ancestry.
      return { ...capture, rows: capture.rows.filter((row) => row.pid !== expected.pid) }
    }
    if (sequence === readSequence) {
      ownedPids =
        collectDescendantRows(expected.pid, capture.rows, capture.capturedAtMs).reDerivedPids ??
        new Set()
    }
    return capture
  }
  // The table keeps its own budget; the two bounded identity reads surround it.
  ownedTable.deadlineAllowanceMs = (timeoutMs) =>
    2 * PROCESS_ROW_TIMEOUT_MS + (readTable.deadlineAllowanceMs?.(timeoutMs) ?? 0)
  const snapshot = await captureDescendantSnapshot(expected.pid, { readTable: ownedTable })
  if (!snapshot?.root || rootRetired) {
    deps.onCaptured?.()
    return 'unverifiable'
  }
  // W must survive to finish the independent group stop, including after H disappears.
  snapshot.descendants = snapshot.descendants.filter((row) => row.pid !== identity.watcher.pid)
  const proved = new Map<number, ProviderProcessRow>()
  for (const r of snapshot.descendants) {
    const l = hasUnambiguousStartIdentity(r, snapshot.capturedAtMs) ? null : await readRow(r.pid)
    const ok = l && l !== 'unverifiable' && !l.zombie && l.startResolution !== 'second'
    void (ok && l.ppid === r.ppid && l.pgid === r.pgid && proved.set(r.pid, l))
  }
  deps.onCaptured?.()
  if (snapshot.descendants.length === 0) {
    return 'exited'
  }
  const wait = deps.waitUntilSignal ? await deps.waitUntilSignal : (deps.signalDelayMs ?? 0)
  if (wait === null) {
    return 'exited'
  }
  const end = performance.now() + wait
  while (performance.now() < end && !providerGroupAbsent(identity.pgid)) {
    await delay(Math.min(25, Math.max(1, end - performance.now())))
  }
  const byPid: Record<string, number> = {}
  for (const [pid, exp] of proved) {
    const row = snapshot.descendants.find((d) => d.pid === pid)
    const needWait = row && !hasUnambiguousStartIdentity(row, Date.now())
    await (needWait ? delay(1_050 - (Date.now() % 1_000)) : undefined)
    const [now, l] = [Date.now(), row ? await readRow(pid, exp.startResolution) : null]
    const match = l && l !== 'unverifiable' && !l.zombie && sameProviderProcess(exp, l)
    void (match && (byPid[pid] = now))
  }
  snapshot.capturedAtMsByPid = Object.keys(byPid).length ? byPid : snapshot.capturedAtMsByPid
  const capAt = (pid: number) => snapshot.capturedAtMsByPid?.[String(pid)] ?? snapshot.capturedAtMs
  const targets = new Map(snapshot.descendants.map((row) => [row.pid, row]))
  const sendSignal = deps.sendSignal ?? sendDescendantSignal
  const needsAncestry = snapshot.descendants.some(
    (row) => !hasUnambiguousStartIdentity(row, capAt(row.pid))
  )
  // Fault parity: finish owned tools before EOF/TERM can remove the last ancestry anchor.
  return terminateDescendantSnapshotWithVerdict(snapshot, {
    readTable: needsAncestry ? ownedTable : readTable,
    sendSignal: (pid, signal) => {
      const row = targets.get(pid)
      if (
        row &&
        (hasUnambiguousStartIdentity(row, capAt(pid)) || (!rootRetired && ownedPids.has(pid)))
      ) {
        sendSignal(pid, signal)
      }
    },
    requireIdentityBeforeSignal: true,
    graceMs: 0,
    keepAlive: true
  })
}
