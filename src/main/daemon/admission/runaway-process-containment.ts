import { randomUUID } from 'node:crypto'
import { sendDescendantSignal } from '../../pty/process-retirement/pty-descendant-termination'
import {
  collectSubtrees,
  liveRecordedRows,
  readProcessRows,
  writePausedTree,
  type PausedTreeRecord,
  type TimedProcessRow
} from './paused-process-trees'

/** How much of a storm one subtree must hold before the processes above it are left running. */
const RUNAWAY_SHARE = 0.8
const SWEEP_INTERVAL_MS = 50
const SWEEP_LIMIT_MS = 15_000

/** The lowest process whose subtree holds most of what the storm started, so the agent and shell above it stay usable. */
function findRunawaySource(
  rootPid: number,
  rows: readonly TimedProcessRow[],
  risingSince: number
): number | null {
  const [root, ...descendants] = collectSubtrees(new Set([rootPid]), rows)
  if (!root || root.zombie) {
    return null
  }
  // Start times are whole seconds.
  const sinceMs = Math.floor(risingSince / 1_000) * 1_000
  const startedUnder = new Map<number, number>()
  for (const row of descendants.toReversed()) {
    const count = (startedUnder.get(row.pid) ?? 0) + (row.startedAtMs >= sinceMs ? 1 : 0)
    startedUnder.set(row.pid, count)
    startedUnder.set(row.ppid, (startedUnder.get(row.ppid) ?? 0) + count)
  }
  const total = startedUnder.get(rootPid) ?? 0
  if (total === 0) {
    return null
  }
  let source = rootPid
  for (const row of descendants) {
    if (row.ppid === source && (startedUnder.get(row.pid) ?? 0) >= total * RUNAWAY_SHARE) {
      source = row.pid
    }
  }
  return source
}

export type RunawayPause = { processCount: number; contained: boolean }

/**
 * The tree forks while it is signalled, so sweep until a read finds none running. A process is recorded first and
 * signalled only once a later read confirms it, with nothing awaited in between: what cannot be recorded is never paused.
 */
export async function pauseRunawayTree(options: {
  runtimeDir: string
  sessionId: string
  risingSince: number
  /** The terminal's root process, or null once it exits. */
  rootPid: () => number | null
  isStopping: () => boolean
}): Promise<RunawayPause | null> {
  const rootPid = options.rootPid()
  if (rootPid === null) {
    return null
  }
  const startedAtByPid = new Map<number, number>()
  const record: PausedTreeRecord = {
    id: randomUUID(),
    sessionId: options.sessionId,
    pausedAt: Date.now(),
    sweeping: true,
    processes: []
  }
  const deadline = Date.now() + SWEEP_LIMIT_MS
  let contained = false
  try {
    while (Date.now() < deadline && !options.isStopping()) {
      const rows = await readProcessRows()
      if (rows) {
        let targets = new Set(liveRecordedRows(record.processes, rows).map((row) => row.pid))
        if (record.processes.length === 0) {
          const source =
            options.rootPid() === rootPid
              ? findRunawaySource(rootPid, rows, options.risingSince)
              : null
          if (source === null) {
            return null
          }
          targets = new Set([source])
        }
        // Processes someone else stopped are not recorded, so Resume leaves them as they were.
        const running = collectSubtrees(targets, rows).filter((row) => !row.stopped && !row.zombie)
        if (running.length === 0) {
          contained = true
          break
        }
        const unrecorded: TimedProcessRow[] = []
        for (const row of running) {
          if (startedAtByPid.get(row.pid) === row.startedAtMs) {
            sendDescendantSignal(row.pid, 'SIGSTOP')
          } else {
            unrecorded.push(row)
          }
        }
        if (unrecorded.length > 0) {
          for (const row of unrecorded) {
            startedAtByPid.set(row.pid, row.startedAtMs)
          }
          record.processes = [...startedAtByPid].map(([pid, startedAtMs]) => ({ pid, startedAtMs }))
          await writePausedTree(options.runtimeDir, record)
        }
      }
      await new Promise((resolve) => setTimeout(resolve, SWEEP_INTERVAL_MS))
    }
  } finally {
    if (record.processes.length > 0) {
      await writePausedTree(options.runtimeDir, { ...record, sweeping: false })
    }
  }
  return record.processes.length > 0 ? { processCount: record.processes.length, contained } : null
}
