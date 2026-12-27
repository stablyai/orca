import { close, open, read } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import {
  applyProcessCpuRates,
  CPU_MIN_SAMPLE_MS,
  CPU_STALE_AFTER_MS,
  type ProcessCpuTimes
} from './process-cpu-rate'
import { collectSubtree, type ProcIndex } from './process-index'

// /proc/<pid>/stat counts in USER_HZ, 100 a second on every Linux architecture Node ships for.
const TICKS_PER_MS = 0.1
const SECOND_READING_AFTER_MS = 200
// Keeps libuv's threads busy: a few reads at a time spend more CPU waking them than reading.
const MAX_CONCURRENT_READS = 16

type Reading = {
  atMs: number
  times: Map<number, ProcessCpuTimes>
}

let previous:
  | (Reading & {
      /** Every process of that sweep, read or not, so a later start can be told apart. */
      listed: ReadonlySet<number>
      rates: ReadonlyMap<number, number>
    })
  | null = null

/**
 * Replaces ps's CPU column, which procps averages over each process's whole life, with the use
 * between two readings. Only counted processes are read, so the cost does not grow with the host.
 * Rows stay as they were on a host with no readable /proc.
 */
export async function applyLinuxProcessCpu(
  index: ProcIndex,
  /** Counted with everything under them: terminal shells and chat agents. */
  treeRoots: readonly (number | null)[],
  /** Counted alone: this server and the terminal daemon. */
  singles: readonly (number | null)[]
): Promise<void> {
  const counted = new Set(singles.filter((pid) => pid !== null))
  for (const root of treeRoots) {
    for (const pid of root === null ? [] : collectSubtree(index, root, counted)) {
      counted.add(pid)
    }
  }
  const rows = [...index.byPid.values()]
  if (previous && performance.now() - previous.atMs < CPU_MIN_SAMPLE_MS) {
    // Too soon for a new rate, so this caller gets the one just measured.
    for (const row of rows) {
      row.cpu = previous.rates.get(row.pid) ?? 0
    }
    return
  }
  let current = await readCpuTimes(counted)
  if (current.times.size === 0) {
    return
  }
  const recent = previous && current.atMs - previous.atMs <= CPU_STALE_AFTER_MS ? previous : null
  let before: Reading = recent ?? current
  if (!recent) {
    await sleep(SECOND_READING_AFTER_MS)
    current = await readCpuTimes(counted)
  } else {
    for (const [pid, { startTimeId }] of current.times) {
      // In no earlier sweep, so it started since and all its CPU time is new.
      if (!recent.listed.has(pid)) {
        before.times.set(pid, { cpuTicks: 0n, startTimeId })
      }
    }
  }
  for (const row of rows) {
    row.cpu = 0
  }
  applyProcessCpuRates(rows, current.times, before.times, current.atMs - before.atMs, TICKS_PER_MS)
  previous = {
    ...current,
    listed: new Set(index.byPid.keys()),
    rates: new Map(rows.map((row) => [row.pid, row.cpu]))
  }
}

async function readCpuTimes(pids: ReadonlySet<number>): Promise<Reading> {
  const reading: Reading = { atMs: performance.now(), times: new Map() }
  await forEachWithConcurrency([...pids], MAX_CONCURRENT_READS, async (pid) => {
    const stat = await readStat(pid)
    // Past the parenthesised name, which may hold spaces: field 3 is the first one here.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const [userTicks, systemTicks, startTimeId] = [fields[11], fields[12], fields[19]]
    if (startTimeId) {
      reading.times.set(pid, { cpuTicks: BigInt(userTicks) + BigInt(systemTicks), startTimeId })
    }
  })
  return reading
}

/** A quarter of the CPU of fs/promises.readFile; '' for a process that exited or is hidden. */
function readStat(pid: number): Promise<string> {
  return new Promise((resolve) => {
    open(`/proc/${pid}/stat`, 'r', (openError, fd) => {
      if (openError) {
        resolve('')
        return
      }
      // The fields used here end well within 1 KiB.
      const buffer = Buffer.allocUnsafe(1024)
      read(fd, buffer, 0, buffer.length, null, (readError, length) => {
        close(fd, () => resolve(readError ? '' : buffer.toString('latin1', 0, length)))
      })
    })
  })
}
