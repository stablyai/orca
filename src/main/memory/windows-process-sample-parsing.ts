import { executableBasename } from './process-index'
import {
  iterateProcessOutputLines,
  PROCESS_OUTPUT_FIELD_SCAN_MAX_CHARS
} from '../../shared/process-observation/process-output-field-scanner'

export const TYPEPERF_COUNTERS = [
  '\\Process(*)\\ID Process',
  '\\Process(*)\\Creating Process ID',
  '\\Process(*)\\Working Set',
  '\\Process(*)\\Private Bytes'
] as const
/** Requested only while agent trees are sampled, which need start order. */
export const TYPEPERF_START_COUNTER = '\\Process(*)\\Elapsed Time'
/** CIM reports .NET UTC ticks, 100 ns intervals since 0001-01-01. */
export const WINDOWS_UNIX_EPOCH_TICKS = 621_355_968_000_000_000n

const TYPEPERF_MAX_INSTANCES = 4_096
// Derive both caps from counter count so adding counters cannot silently reduce supported processes.
const TYPEPERF_MAX_FIELDS = 1 + (TYPEPERF_COUNTERS.length + 1) * TYPEPERF_MAX_INSTANCES
const TYPEPERF_MAX_LINE_CHARS = (TYPEPERF_COUNTERS.length + 1) * 256 * 1024

export type WindowsProcessResourceRow = {
  pid: number
  ppid: number
  /** Percent of one core; may exceed 100 across cores. */
  cpu: number
  /** Resident memory in bytes. */
  memory: number
  /** Committed bytes, including paged-out memory; absent when unavailable. */
  privateMemory?: number
  name?: string
  startTicks?: bigint
}

export type WindowsCpuTimes = {
  cpuTicks: bigint
  startTimeId: string
}

export type ParsedWindowsProcessSample = {
  rows: WindowsProcessResourceRow[]
  cpuByPid: Map<number, WindowsCpuTimes>
}

type TypeperfProcessFields = {
  name?: string
  pid?: number
  ppid?: number
  memory?: number
  privateMemory?: number
  elapsedSeconds?: number
}

export function parseWindowsProcessSample(stdout: string): ParsedWindowsProcessSample {
  const rows: WindowsProcessResourceRow[] = []
  const cpuByPid = new Map<number, WindowsCpuTimes>()
  for (const line of iterateProcessOutputLines(stdout)) {
    const fields = parseCimTabFields(line)
    if (fields.length < 3) {
      continue
    }
    const pid = Number.parseInt(fields[0], 10)
    const ppid = Number.parseInt(fields[1], 10)
    const memory = Number.parseInt(fields[2], 10)
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(ppid) || ppid < 0) {
      continue
    }
    const privateMemory = parseCimPageFileBytes(fields[6])
    const name = executableBasename(fields[7])
    const startTicks = parseUnsignedBigInt(fields[5])
    rows.push({
      pid,
      ppid,
      cpu: 0,
      memory: Number.isFinite(memory) && memory > 0 ? memory : 0,
      ...(privateMemory === null ? {} : { privateMemory }),
      ...(name ? { name } : {}),
      ...(startTicks ? { startTicks } : {})
    })

    const kernelTicks = parseUnsignedBigInt(fields[3])
    const userTicks = parseUnsignedBigInt(fields[4])
    const startTimeId = fields[5] ?? ''
    if (
      kernelTicks !== null &&
      userTicks !== null &&
      /^\d+$/.test(startTimeId) &&
      !/^0+$/.test(startTimeId)
    ) {
      cpuByPid.set(pid, { cpuTicks: kernelTicks + userTicks, startTimeId })
    }
  }
  return { rows, cpuByPid }
}

function parseCimTabFields(line: string): string[] {
  // CIM nulls are empty tab fields; collapsing whitespace would shift resource columns.
  if (line.length > PROCESS_OUTPUT_FIELD_SCAN_MAX_CHARS) {
    return []
  }
  return line.split('\t', 8).map((field) => field.trim())
}

/** PageFileUsage reports KiB; missing values must remain distinct from measured zero. */
function parseCimPageFileBytes(field: string | undefined): number | null {
  if (!field) {
    return null
  }
  const kb = Number.parseInt(field, 10)
  return Number.isSafeInteger(kb) && kb >= 0 ? kb * 1024 : null
}

export function parseTypeperfProcessOutput(
  stdout: string,
  withNames = false
): WindowsProcessResourceRow[] {
  let headers: string[] | null = null
  let values: string[] | null = null

  for (const line of iterateProcessOutputLines(stdout)) {
    if (!line || line.length > TYPEPERF_MAX_LINE_CHARS) {
      continue
    }
    const fields = parseTypeperfCsvLine(line)
    if (!headers && fields[0]?.startsWith('(PDH-CSV')) {
      headers = fields
      continue
    }
    if (headers && fields.length === headers.length) {
      values = fields
      break
    }
  }

  if (!headers || !values) {
    return []
  }

  // PDH-CSV timestamps are local MM/DD/YYYY HH:mm:ss.SSS. Parsing later must not shift starts.
  const stamp = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2}:\d{2}\.\d{3})$/.exec(values[0])
  const sampledAt = stamp
    ? Date.parse(`${stamp[3]}-${stamp[1]}-${stamp[2]}T${stamp[4]}`)
    : Number.NaN
  const observedTicks = Number.isFinite(sampledAt)
    ? WINDOWS_UNIX_EPOCH_TICKS + BigInt(sampledAt) * 10_000n
    : undefined
  const byInstance = new Map<string, TypeperfProcessFields>()
  for (let index = 1; index < headers.length; index += 1) {
    const path = parseTypeperfCounterPath(headers[index])
    if (!path || path.instance === '_Total') {
      continue
    }
    const value = Number.parseFloat(values[index])
    if (!Number.isFinite(value)) {
      continue
    }
    // Instances are `<exe without .exe>#<n>` when names repeat.
    const row =
      byInstance.get(path.instance) ??
      (withNames ? { name: executableBasename(path.instance.replace(/#\d+$/, '')) } : {})
    if (path.counter === 'ID Process') {
      row.pid = Math.trunc(value)
    } else if (path.counter === 'Creating Process ID') {
      row.ppid = Math.trunc(value)
    } else if (path.counter === 'Working Set') {
      row.memory = value
    } else if (path.counter === 'Private Bytes') {
      row.privateMemory = value
    } else if (path.counter === 'Elapsed Time') {
      row.elapsedSeconds = value
    }
    byInstance.set(path.instance, row)
  }

  const rows: WindowsProcessResourceRow[] = []
  for (const row of byInstance.values()) {
    if (row.pid === undefined || row.pid <= 0 || row.ppid === undefined || row.ppid < 0) {
      continue
    }
    rows.push({
      pid: row.pid,
      ppid: row.ppid,
      cpu: 0,
      memory: row.memory !== undefined && row.memory > 0 ? row.memory : 0,
      ...(row.privateMemory !== undefined && row.privateMemory >= 0
        ? { privateMemory: row.privateMemory }
        : {}),
      ...(row.name ? { name: row.name } : {}),
      ...(observedTicks !== undefined &&
      row.elapsedSeconds !== undefined &&
      row.elapsedSeconds >= 0 &&
      row.elapsedSeconds < 1e9
        ? {
            startTicks: observedTicks - BigInt(Math.round(row.elapsedSeconds * 10_000_000))
          }
        : {})
    })
  }
  return rows
}

function parseTypeperfCounterPath(path: string): { instance: string; counter: string } | null {
  const processStart = path.lastIndexOf('\\Process(')
  const counterStart = path.lastIndexOf(')\\')
  if (processStart === -1 || counterStart <= processStart + 9) {
    return null
  }
  return {
    instance: path.slice(processStart + 9, counterStart),
    counter: path.slice(counterStart + 2)
  }
}

function parseTypeperfCsvLine(line: string): string[] {
  const fields: string[] = []
  let value = ''
  let quoted = false

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"'
        index += 1
      } else {
        quoted = !quoted
      }
      continue
    }
    if (char === ',' && !quoted) {
      fields.push(value)
      value = ''
      if (fields.length >= TYPEPERF_MAX_FIELDS) {
        return []
      }
      continue
    }
    value += char
  }
  fields.push(value)
  return fields
}

function parseUnsignedBigInt(value: string | undefined): bigint | null {
  if (!value || !/^\d+$/.test(value)) {
    return null
  }
  try {
    return BigInt(value)
  } catch {
    return null
  }
}
