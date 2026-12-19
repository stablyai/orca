import type { BigIntStats } from 'node:fs'
import { open, stat, type FileHandle } from 'node:fs/promises'
import { readFileHandleBytes } from '../../../filesystem/local-file-io/local-regular-file-read'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import type { CodexSessionBackfillAuditCoverage } from '../backfill/codex-session-backfill-audit'
import type { ProcessedHealThreads } from '../index/codex-session-index-heal-ledger-read'
import type { PendingHealThread } from '../index/codex-session-index-heal-state'

export type LedgerRange = { handle: FileHandle; start: number; end: number }
type Cursor = { opening: BigIntStats; offset: number; prefix: Buffer; boundary: Buffer }
type Snapshot<T> = { cursors: Cursor[]; value: T }
export type LedgerLease<T> = { value: T; release?: () => void }

async function windowAt(handle: FileHandle, position: number, size: number): Promise<Buffer> {
  const buffer = await readFileHandleBytes(handle, position, size)
  if (buffer.length !== size) {
    throw new Error('Short ledger probe')
  }
  return buffer
}

function matches(a: BigIntStats, b: BigIntStats): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  )
}

async function inspect(handle: FileHandle, opening: BigIntStats, old?: Cursor): Promise<Cursor> {
  const offset = Number(opening.size)
  const length = Math.min(4096, offset)
  const prefix = await windowAt(handle, 0, length)
  const boundary = offset === length ? prefix : await windowAt(handle, offset - length, length)
  if (offset && boundary.at(-1) !== 10) {
    throw new Error('Incomplete ledger tail')
  }
  if (old) {
    const sameSize = offset === old.offset
    const previousEnd = sameSize
      ? boundary
      : await windowAt(handle, old.offset - old.boundary.length, old.boundary.length)
    if (
      old.opening.dev !== opening.dev ||
      old.opening.ino !== opening.ino ||
      offset < old.offset ||
      (sameSize && !matches(opening, old.opening)) ||
      !prefix.subarray(0, old.prefix.length).equals(old.prefix) ||
      !previousEnd.equals(old.boundary)
    ) {
      throw new Error('Ledger prefix changed')
    }
  }
  return { opening, offset, prefix, boundary }
}

type Fold<T> = (previous?: T, ranges?: LedgerRange[]) => Promise<T>

async function readSnapshot<T>(paths: string[], fold: Fold<T>, previous?: Snapshot<T>) {
  const handles: FileHandle[] = []
  try {
    for (const path of paths) {
      handles.push(await open(path, 'r'))
    }
    const stats = await Promise.all(handles.map((handle) => handle.stat({ bigint: true })))
    const size = stats.reduce((sum, file) => sum + file.size, 0n)
    if (
      size < 64n * 1024n ||
      size > 16n * 1024n * 1024n ||
      !stats.every((file) => file.isFile() && file.dev > 0n && file.ino > 0n)
    ) {
      return
    }
    const cursors: Cursor[] = []
    for (const [i, handle] of handles.entries()) {
      cursors.push(await inspect(handle, stats[i], previous?.cursors[i]))
    }
    const ranges = handles.map((handle, i) => ({
      handle,
      start: previous?.cursors[i].offset ?? 0,
      end: cursors[i].offset
    }))
    const value = await fold(previous?.value, ranges)
    for (const [i, path] of paths.entries()) {
      if (!matches(stats[i], await stat(path, { bigint: true }))) {
        throw new Error('Ledger changed during read')
      }
    }
    return { value, cursors }
  } finally {
    await Promise.all(handles.map((handle) => handle.close()))
  }
}

class LedgerCache<T> {
  private slot?: { key: string; snapshot?: Snapshot<T>; timer?: NodeJS.Timeout }

  constructor(private readonly entries: (value: T) => number) {}

  reset(): void {
    clearTimeout(this.slot?.timer)
    this.slot = undefined
  }

  async read(paths: string[], scope: string, fold: Fold<T>): Promise<LedgerLease<T>> {
    const key = JSON.stringify([scope, ...paths])
    const prior = this.slot
    // A pass keeps exclusive ownership of its sets until release, even across invalidation.
    const shuttingDown = isHostShuttingDown()
    if (shuttingDown || (prior && !prior.snapshot)) {
      if (shuttingDown || prior?.key !== key) {
        this.reset()
      }
      return { value: await fold() }
    }
    const previous = prior?.key === key ? prior.snapshot : undefined
    this.reset()
    const owner = { key }
    this.slot = owner
    let next: Snapshot<T> | undefined
    for (const seed of previous ? [previous, undefined] : [undefined]) {
      try {
        next = await readSnapshot(paths, fold, seed)
        break
      } catch {
        // Discard both folds together. A lost outcome prefix can resurrect pending rows.
      }
    }
    if (!next || this.entries(next.value) > 100_000) {
      try {
        return { value: next?.value ?? (await fold()) }
      } finally {
        if (this.slot === owner) {
          this.reset()
        }
      }
    }
    return {
      value: next.value,
      release: () => {
        if (this.slot !== owner) {
          return
        }
        this.reset()
        if (!isHostShuttingDown()) {
          const timer = setTimeout(() => {
            if (this.slot?.timer === timer) {
              this.reset()
            }
          }, 5 * 60_000)
          this.slot = { key, snapshot: next, timer: timer.unref() }
        }
      }
    }
  }
}

export const auditCoverageCache = new LedgerCache<CodexSessionBackfillAuditCoverage>(
  (value) => value.fileEventIds.size + value.diagnosticEventIds.size
)
export const healCache = new LedgerCache<{
  processed: ProcessedHealThreads
  pending: Map<string, PendingHealThread>
}>(
  ({ processed, pending }) =>
    pending.size + Object.values(processed).reduce((sum, ids) => sum + ids.size, 0)
)
