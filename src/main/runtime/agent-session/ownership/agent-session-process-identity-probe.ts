/** PID presence alone cannot protect a single-writer lease from reuse.
 * Start time/token evidence varies by host; unavailable identity stays indeterminate, never alive/dead proof. */

import { readFile } from 'node:fs/promises'
import type {
  AgentSessionOwnerProbe,
  AgentSessionProcessIdentityField
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionProcessIdentity } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { runProcess } from '@orca/process-host'
import { psLocaleEnvironment } from '../../../../shared/process-observation/tables/ps-locale-environment'
import { runPsInProcess } from '../../../../shared/process-observation/darwin/libproc-process-table'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessIdentityTableFresh
} from '../../../windows/windows-process-table'

// Allow scheduler/clock granularity differences in process start times.
export const PROCESS_START_TIME_TOLERANCE_MS = 2_000

const PROCESS_START_TIME_TIMEOUT_MS = 5_000

type ProcessObservation = { startTimeMs: number; exited: boolean }

export type AgentSessionProcessProbeDeps = {
  /** ESRCH means gone; EPERM means present but owned by another user. */
  isPidPresent?: (pid: number) => boolean
  readProcess?: typeof readProcessObservation
  /** Token the running child echoed back through the adapter handshake or provider hook. */
  readEchoedSpawnToken?: (identity: AgentSessionProcessIdentity) => Promise<string | null>
  platform?: NodeJS.Platform
}

function defaultIsPidPresent(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Only ESRCH proves absence; permissions and transient failures remain inconclusive.
    return !(
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ESRCH'
    )
  }
}

async function readLinuxProcess(pid: number): Promise<ProcessObservation | null> {
  try {
    const [stat, systemStat] = await Promise.all([
      readFile(`/proc/${pid}/stat`, 'utf-8'),
      readFile('/proc/stat', 'utf-8')
    ])
    // /proc comm may contain spaces; parse starttime (field 22) after its closing parenthesis.
    const end = stat.lastIndexOf(') ')
    const fields = stat
      .slice(end + 2)
      .trim()
      .split(/\s+/)
    const ticks = Number(fields[19])
    const bootTimeSeconds = Number(/^btime\s+(\d+)$/m.exec(systemStat)?.[1])
    if (
      end === -1 ||
      !stat.startsWith(`${pid} (`) ||
      !/^[A-Za-z]$/.test(fields[0]) ||
      !Number.isSafeInteger(ticks) ||
      ticks < 0 ||
      !Number.isSafeInteger(bootTimeSeconds)
    ) {
      return null
    }
    return {
      startTimeMs: Math.round(bootTimeSeconds * 1000 + (ticks / 100) * 1000),
      // A zombie thread-group leader can still have live threads (field 20).
      exited: /^[ZXx]$/.test(fields[0]) && fields[17] === '1'
    }
  } catch {
    return null
  }
}

async function readDarwinProcesses(
  pids: readonly number[]
): Promise<Map<number, ProcessObservation>> {
  const observed = new Map<number, ProcessObservation>()
  if (pids.length === 0) {
    return observed
  }
  try {
    const args = ['-o', 'pid=,stat=,lstart=', '-p', pids.join(',')]
    const env = psLocaleEnvironment()
    const result =
      (await runPsInProcess(args, { env, timeoutMs: PROCESS_START_TIME_TIMEOUT_MS })) ??
      (await runProcess({ program: 'ps', args, env, timeoutMs: PROCESS_START_TIME_TIMEOUT_MS }))
    if (result.timedOut || result.outputTruncated || result.code !== 0) {
      return observed
    }
    for (const line of result.stdout.split('\n')) {
      const match = /^\s*(\d+)\s+([DIRSTUZ?][<NXEVLs+]*)\s+(.+?)\s*$/.exec(line)
      if (!match) {
        continue
      }
      const pid = Number(match[1])
      const stat = match[2]
      const startTimeMs = Date.parse(match[3])
      if (Number.isSafeInteger(pid) && Number.isFinite(startTimeMs)) {
        // Darwin marks P_WEXIT with E. Plain U can still return from I/O.
        observed.set(pid, { startTimeMs, exited: stat.startsWith('Z') || stat.includes('E') })
      }
    }
  } catch {
    // A missing process table is unknown, never evidence that every owner exited.
  }
  return observed
}

async function readProcessObservations(
  pids: readonly number[],
  platform: NodeJS.Platform
): Promise<Map<number, ProcessObservation>> {
  const unique = new Set(pids)
  if (platform === 'darwin') {
    return readDarwinProcesses([...unique])
  }
  const observed = new Map<number, ProcessObservation>()
  if (platform === 'linux') {
    await Promise.all(
      [...unique].map(async (pid) => {
        const row = await readLinuxProcess(pid)
        if (row) {
          observed.set(pid, row)
        }
      })
    )
    return observed
  }
  if (platform !== 'win32' || unique.size === 0 || !isWindowsProcessStartTimeAvailable()) {
    return observed
  }
  try {
    const table = await readWindowsProcessIdentityTableFresh()
    for (const { pid, creationTimeMs } of table) {
      if (unique.has(pid) && creationTimeMs !== undefined) {
        observed.set(pid, { startTimeMs: creationTimeMs, exited: false })
      }
    }
  } catch {
    // A missing process table is unknown, never evidence that every owner exited.
  }
  return observed
}

export async function readProcessObservation(
  pid: number,
  platform: NodeJS.Platform = process.platform
): Promise<ProcessObservation | null> {
  return (await readProcessObservations([pid], platform)).get(pid) ?? null
}

/** Start time guards PID reuse when no provider hook can echo the spawn token. */
export async function readProcessStartTimeMs(
  pid: number,
  platform: NodeJS.Platform = process.platform
): Promise<number | null> {
  return (await readProcessObservation(pid, platform))?.startTimeMs ?? null
}

export type AgentSessionProcessBatchProbeDeps = Omit<
  AgentSessionProcessProbeDeps,
  'readProcess'
> & {
  readProcesses?: typeof readProcessObservations
}

export async function probeAgentSessionProcessIdentities(args: {
  identities: readonly AgentSessionProcessIdentity[]
  deps?: AgentSessionProcessBatchProbeDeps
}): Promise<AgentSessionOwnerProbe[]> {
  const deps = args.deps ?? {}
  const platform = deps.platform ?? process.platform
  const pids = args.identities
    .filter((identity) => platform !== 'win32' || identity.processStartTimeMs !== null)
    .map((identity) => identity.pid)
  const readProcesses = deps.readProcesses ?? readProcessObservations
  const rows = await readProcesses(pids, platform).catch(
    () => new Map<number, ProcessObservation>()
  )
  return Promise.all(
    args.identities.map((identity) =>
      probeAgentSessionProcessIdentity({
        identity,
        deps: {
          ...deps,
          platform,
          readProcess: async (pid) => rows.get(pid) ?? null
        }
      })
    )
  )
}

/** Observed exit of this exact owner outranks other identity probes. */
export async function probeAgentSessionProcessIdentity(args: {
  identity: AgentSessionProcessIdentity
  observedExit?: boolean
  deps?: AgentSessionProcessProbeDeps
}): Promise<AgentSessionOwnerProbe> {
  const { identity } = args
  const deps = args.deps ?? {}
  if (args.observedExit) {
    return { outcome: 'exit-observed' }
  }
  const isPidPresent = deps.isPidPresent ?? defaultIsPidPresent
  if (!isPidPresent(identity.pid)) {
    return { outcome: 'pid-absent' }
  }
  const matchedOn: AgentSessionProcessIdentityField[] = []
  const echoedToken = await deps.readEchoedSpawnToken?.(identity).catch(() => null)
  if (echoedToken !== null && echoedToken !== undefined) {
    if (echoedToken !== identity.spawnToken) {
      return { outcome: 'identity-mismatch', field: 'spawn-token' }
    }
    matchedOn.push('spawn-token')
  }
  const platform = deps.platform ?? process.platform
  if (identity.processStartTimeMs !== null || platform === 'darwin' || platform === 'linux') {
    const readProcess = deps.readProcess ?? readProcessObservation
    const row = await readProcess(identity.pid, platform).catch(() => null)
    if (row && identity.processStartTimeMs !== null) {
      if (
        Math.abs(row.startTimeMs - identity.processStartTimeMs) > PROCESS_START_TIME_TOLERANCE_MS
      ) {
        if (matchedOn.includes('spawn-token')) {
          // Contradictions cannot prove a token-authenticated child dead.
          return { outcome: 'indeterminate', reason: 'process identity evidence contradicted' }
        }
        return { outcome: 'identity-mismatch', field: 'process-start-time' }
      }
      matchedOn.push('process-start-time')
    }
    if (row?.exited) {
      return { outcome: 'exit-observed' }
    }
  }
  if (matchedOn.length === 0) {
    // Existing PID without reuse-safe evidence cannot authorize another writer.
    return {
      outcome: 'indeterminate',
      reason: 'pid present but neither spawn token nor start time could be verified'
    }
  }
  return { outcome: 'identity-matched', matchedOn }
}

/** Unrecorded reservations need positive no-start proof: neither token-bearing processes nor later provider activity. */
export async function probeAgentSessionReservation(args: {
  spawnToken: string
  findProcessesWithSpawnToken: (spawnToken: string) => Promise<number[] | null>
  hasProviderActivitySinceReservation: () => Promise<boolean | null>
}): Promise<AgentSessionOwnerProbe> {
  const pids = await args.findProcessesWithSpawnToken(args.spawnToken).catch(() => null)
  if (pids === null) {
    return { outcome: 'indeterminate', reason: 'host could not enumerate spawn tokens' }
  }
  if (pids.length > 0) {
    return {
      outcome: 'indeterminate',
      reason: `reservation spawn token is live on ${pids.length} process(es)`
    }
  }
  const providerActivity = await args.hasProviderActivitySinceReservation().catch(() => null)
  if (providerActivity === null) {
    return { outcome: 'indeterminate', reason: 'provider activity since reservation is unknown' }
  }
  return providerActivity
    ? { outcome: 'indeterminate', reason: 'provider saw activity after the reservation' }
    : { outcome: 'reservation-unused' }
}
