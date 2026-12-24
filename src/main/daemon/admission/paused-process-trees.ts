import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type {
  PausedProcessTree,
  PausedProcessTreeAction,
  PausedProcessTreeOutcome
} from '../../../shared/terminal/pty/admission/paused-process-tree'
import { readFreshUtcProcessTable } from '../../pty/process-retirement/pty-descendant-fresh-table'
import {
  readProcessTableBeforeDeadline,
  sendDescendantSignal
} from '../../pty/process-retirement/pty-descendant-termination'
import type { ProcessTableRow } from '../../pty/process-retirement/pty-process-table-parser'

// One file per tree, in the directory every daemon generation shares: a crash, restart or handover cannot lose a
// paused tree, and the app can settle one with no daemon running.
const PAUSED_TREES_DIR = 'paused-process-trees'
const TABLE_TIMEOUT_MS = 3_000
const KILL_ATTEMPTS = 20
const KILL_RETRY_MS = 100
/** Longer than any sweep; an older record still marked sweeping belongs to a daemon that died. */
const ABANDONED_SWEEP_MS = 60_000

/** The start is absolute, so a record still matches after the machine changes time zone. */
export type TimedProcessRow = Omit<ProcessTableRow, 'startedAt'> & { startedAtMs: number }

export type PausedTreeRecord = {
  id: string
  sessionId: string
  pausedAt: number
  /** The daemon is still adding processes, so nobody else may settle the tree yet. */
  sweeping: boolean
  processes: { pid: number; startedAtMs: number }[]
}

/** Null when the table is unreadable. A pid listed twice identifies neither process, so both rows go. */
export async function readProcessRows(): Promise<TimedProcessRow[] | null> {
  const capture = await readProcessTableBeforeDeadline(readFreshUtcProcessTable, TABLE_TIMEOUT_MS)
  if (!capture) {
    return null
  }
  const counts = new Map<number, number>()
  for (const { pid } of capture.rows) {
    counts.set(pid, (counts.get(pid) ?? 0) + 1)
  }
  return capture.rows
    .filter((row) => counts.get(row.pid) === 1)
    .map(({ startedAt, ...row }) => ({ ...row, startedAtMs: Date.parse(`${startedAt} UTC`) }))
}

/** The recorded processes still alive under the same pid and start time. */
export function liveRecordedRows(
  processes: PausedTreeRecord['processes'],
  rows: readonly TimedProcessRow[]
): TimedProcessRow[] {
  const startByPid = new Map(processes.map(({ pid, startedAtMs }) => [pid, startedAtMs]))
  return rows.filter((row) => !row.zombie && startByPid.get(row.pid) === row.startedAtMs)
}

/** Each given process and everything under it, parents before children. */
export function collectSubtrees(
  pids: ReadonlySet<number>,
  rows: readonly TimedProcessRow[]
): TimedProcessRow[] {
  const childrenByPpid = new Map<number, TimedProcessRow[]>()
  for (const row of rows) {
    const siblings = childrenByPpid.get(row.ppid)
    if (siblings) {
      siblings.push(row)
    } else {
      childrenByPpid.set(row.ppid, [row])
    }
  }
  const ordered = rows.filter((row) => pids.has(row.pid) && !pids.has(row.ppid))
  const seen = new Set(ordered.map((row) => row.pid))
  for (let index = 0; index < ordered.length; index += 1) {
    for (const child of childrenByPpid.get(ordered[index].pid) ?? []) {
      if (!seen.has(child.pid)) {
        seen.add(child.pid)
        ordered.push(child)
      }
    }
  }
  return ordered
}

export async function writePausedTree(runtimeDir: string, record: PausedTreeRecord): Promise<void> {
  const dir = join(runtimeDir, PAUSED_TREES_DIR)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, `${record.id}.json`)
  await writeFile(`${path}.tmp`, JSON.stringify(record), { mode: 0o600 })
  await rename(`${path}.tmp`, path)
}

function parsePausedTree(text: string): PausedTreeRecord | null {
  const record: PausedTreeRecord | null = JSON.parse(text)
  const valid =
    typeof record?.id === 'string' &&
    typeof record.sessionId === 'string' &&
    typeof record.pausedAt === 'number' &&
    typeof record.sweeping === 'boolean' &&
    Array.isArray(record.processes) &&
    record.processes.every(
      (entry) =>
        Number.isSafeInteger(entry?.pid) && entry.pid > 1 && Number.isFinite(entry.startedAtMs)
    )
  return valid ? record : null
}

async function readSettleableTrees(
  runtimeDir: string
): Promise<{ path: string; record: PausedTreeRecord }[]> {
  const dir = join(runtimeDir, PAUSED_TREES_DIR)
  const names = await readdir(dir).catch((): string[] => [])
  const trees = await Promise.all(
    names
      .filter((name) => name.endsWith('.json'))
      .map(async (name) => {
        const path = join(dir, name)
        try {
          const record = parsePausedTree(await readFile(path, 'utf8'))
          return record ? [{ path, record }] : []
        } catch {
          return []
        }
      })
  )
  return trees
    .flat()
    .filter(({ record }) => !record.sweeping || Date.now() - record.pausedAt > ABANDONED_SWEEP_MS)
}

export async function listPausedProcessTrees(runtimeDir: string): Promise<PausedProcessTree[]> {
  const trees = await readSettleableTrees(runtimeDir)
  if (trees.length === 0) {
    return []
  }
  const rows = await readProcessRows()
  const listed: PausedProcessTree[] = []
  for (const { path, record } of trees) {
    // An unreadable table must not hide a frozen tree.
    const live = rows ? liveRecordedRows(record.processes, rows) : null
    if (live?.length === 0) {
      await unlink(path).catch(() => {})
      continue
    }
    const processCount = live ? live.filter((row) => row.stopped).length : record.processes.length
    if (processCount > 0) {
      const { id, sessionId, pausedAt } = record
      listed.push({ id, sessionId, pausedAt, processCount })
    }
  }
  return listed.sort((a, b) => a.pausedAt - b.pausedAt)
}

/** Matches ids it read, so a caller cannot name a path. */
export async function settlePausedProcessTree(
  runtimeDir: string,
  id: string,
  action: PausedProcessTreeAction
): Promise<PausedProcessTreeOutcome> {
  const tree = (await readSettleableTrees(runtimeDir)).find(({ record }) => record.id === id)
  if (!tree) {
    return 'not-found'
  }
  const { path, record } = tree
  const settled =
    action === 'resume' ? await resumeRecorded(record) : await killRecordedSubtrees(record)
  if (!settled) {
    return 'unsettled'
  }
  await unlink(path).catch(() => {})
  return 'settled'
}

async function resumeRecorded(record: PausedTreeRecord): Promise<boolean> {
  const rows = await readProcessRows()
  if (!rows) {
    return false
  }
  for (const row of liveRecordedRows(record.processes, rows)) {
    if (row.stopped) {
      sendDescendantSignal(row.pid, 'SIGCONT')
    }
  }
  return true
}

async function killRecordedSubtrees(record: PausedTreeRecord): Promise<boolean> {
  for (let attempt = 0; attempt < KILL_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await delay(KILL_RETRY_MS)
    }
    const rows = await readProcessRows()
    if (!rows) {
      continue
    }
    const live = new Set(liveRecordedRows(record.processes, rows).map((row) => row.pid))
    if (live.size === 0) {
      return true
    }
    // Children first: a parent's death orphans its group, and the kernel wakes stopped orphans with SIGCONT.
    for (const row of collectSubtrees(live, rows).toReversed()) {
      sendDescendantSignal(row.pid, 'SIGKILL')
    }
  }
  return false
}
