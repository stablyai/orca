import type { ProcessMemoryMetric } from '../../shared/diagnostics/process-stats-types'
import type { FootprintSample } from './darwin-process-footprint'
import {
  getProcessOutputFields,
  iterateProcessOutputLines
} from '../../shared/process-observation/process-output-field-scanner'

export type ProcRow = {
  pid: number
  ppid: number
  /** Percent of one core; may exceed 100 across cores. */
  cpu: number
  /** Resident bytes from the process table. Footprints are stored in the sample. */
  memory: number
  /** Committed bytes, including paged-out memory; absent when unavailable. */
  privateMemory?: number
  /** Executable basename; never a path or command line. */
  name?: string
  /** Creation time in 100 ns ticks (Windows CIM only); orders a parent before its children. */
  startTicks?: bigint
}

export type ProcIndex = {
  byPid: Map<number, ProcRow>
  childrenOf: Map<number, number[]>
  /** Missing commit counters must not look like measured zero. */
  hasPrivateMemory: boolean
  residentMemoryMetric: ProcessMemoryMetric
  footprintSample: FootprintSample | null
}

/** Index one host sweep, keeping resident memory and footprint measurements separate. */
export function buildProcessIndex(
  rows: ProcRow[],
  sample: FootprintSample | null,
  residentMemoryMetric: ProcessMemoryMetric
): ProcIndex {
  const byPid = new Map<number, ProcRow>()
  const childrenOf = new Map<number, number[]>()
  let hasPrivateMemory = false
  for (const row of rows) {
    byPid.set(row.pid, row)
    hasPrivateMemory ||= row.privateMemory !== undefined
    const siblings = childrenOf.get(row.ppid)
    if (siblings) {
      siblings.push(row.pid)
    } else {
      childrenOf.set(row.ppid, [row.pid])
    }
  }
  return {
    byPid,
    childrenOf,
    hasPrivateMemory,
    footprintSample: sample,
    residentMemoryMetric
  }
}

export function hasProcessFootprintCoverage(
  rows: readonly ProcRow[],
  footprints: ReadonlyMap<number, number>
): boolean {
  return rows.every(({ pid }) => footprints.has(pid))
}

/** Use only a footprint map that covers the rows being summed. */
export function readProcessRowMemory(
  row: ProcRow,
  footprints: ReadonlyMap<number, number> | undefined
): number {
  return footprints?.get(row.pid) ?? row.memory
}

export function measuredMemory(
  index: ProcIndex,
  pid: number,
  footprints: ReadonlyMap<number, number> | undefined
): number | undefined {
  if (footprints) {
    return footprints.get(pid)
  }
  const memory = index.byPid.get(pid)?.memory
  return memory !== undefined && Number.isFinite(memory) && memory > 0 ? memory : undefined
}

export function parsePsOutput(stdout: string, withName = false): ProcRow[] {
  const rows: ProcRow[] = []
  for (const line of iterateProcessOutputLines(stdout)) {
    const fields = getProcessOutputFields(line, 4)
    if (fields.length < 4) {
      continue
    }
    const pid = Number.parseInt(fields[0], 10)
    const ppid = Number.parseInt(fields[1], 10)
    const cpu = Number.parseFloat(fields[2])
    const rssKb = Number.parseInt(fields[3], 10)
    if (Number.isNaN(pid) || Number.isNaN(ppid)) {
      continue
    }
    const name = withName ? executableBasename(PS_COMM_COLUMN.exec(line)?.[1]) : undefined
    rows.push({
      pid,
      ppid,
      cpu: Number.isFinite(cpu) && cpu > 0 ? cpu : 0,
      memory: Number.isFinite(rssKb) && rssKb > 0 ? rssKb * 1024 : 0,
      ...(name ? { name } : {})
    })
  }
  return rows
}

// The name column is last and may hold spaces.
const PS_COMM_COLUMN = /^\s*\S+\s+\S+\s+\S+\s+\S+\s+(.+)$/

const MAX_EXECUTABLE_NAME_CHARS = 64

/** Basename only (paths can carry the user's home directory), without `.exe` so CIM and typeperf agree. */
export function executableBasename(value: string | undefined): string | undefined {
  const base = value
    ?.trim()
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.exe$/i, '')
  return base ? base.slice(0, MAX_EXECUTABLE_NAME_CHARS) : undefined
}

export function collectSubtree(
  index: Pick<ProcIndex, 'byPid' | 'childrenOf'>,
  root: number,
  excludedPids?: ReadonlySet<number>,
  /** Skip children created before their parent (a reused parent PID); needs Windows start times. */
  checkStartOrder = false
): number[] {
  const result: number[] = []
  const seen = new Set<number>()
  const queue = [root]
  while (queue.length > 0) {
    const pid = queue.pop()
    if (pid === undefined) {
      break
    }
    // Earlier PTYs already claimed excluded subtrees; skip their descendants to avoid repeated walks.
    if (seen.has(pid) || excludedPids?.has(pid)) {
      continue
    }
    seen.add(pid)
    if (!checkStartOrder) {
      if (index.byPid.has(pid)) {
        result.push(pid)
      }
      const kids = index.childrenOf.get(pid)
      if (kids) {
        for (const kid of kids) {
          queue.push(kid)
        }
      }
      continue
    }
    const row = index.byPid.get(pid)
    if (row) {
      result.push(pid)
    }
    const kids = index.childrenOf.get(pid)
    if (!kids) {
      continue
    }
    const parentStart = row?.startTicks
    // Only Windows reports start times; elsewhere children are taken without further lookups.
    for (const kid of kids) {
      const kidStart = parentStart === undefined ? undefined : index.byPid.get(kid)?.startTicks
      // Created before its parent: the parent PID was reused, so this is an unrelated process.
      if (parentStart === undefined || kidStart === undefined || kidStart >= parentStart) {
        queue.push(kid)
      }
    }
  }
  return result
}
