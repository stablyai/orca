/** PID presence alone cannot protect a single-writer lease from reuse.
 * Start time/token evidence varies by host; unavailable identity stays indeterminate, never alive/dead proof. */

import { readFile } from 'node:fs/promises'
import type {
  AgentSessionOwnerProbe,
  AgentSessionProcessIdentityField
} from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionProcessIdentity } from '#shared/agent-session/lifecycle/agent-session-record'
import { runProcess } from '@orca/process-host'
import { psLocaleEnvironment } from '#shared/process-observation/tables/ps-locale-environment'
import { runPsInProcess } from '#shared/process-observation/darwin/libproc-process-table'
import { readFreshProcessTable } from '../../../pty/process-retirement/pty-descendant-fresh-table'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessIdentityTableFresh
} from '../../../windows/windows-process-table'

// Allow scheduler/clock granularity differences in process start times.
export const PROCESS_START_TIME_TOLERANCE_MS = 2_000

const PROCESS_START_TIME_TIMEOUT_MS = 5_000

type ProcessObservation = { startTimeMs: number; exited: boolean }

export type AgentSessionProcessProbeDeps = {
  /** False is proof that the PID is absent. */
  isPidPresent?: (pid: number) => boolean
  readProcess?: typeof readProcessObservation
  /** Token the running child echoed back through the adapter handshake or provider hook. */
  readEchoedSpawnToken?: (identity: AgentSessionProcessIdentity) => Promise<string | null>
  platform?: NodeJS.Platform
}

async function defaultIsPidPresent(pid: number, platform: NodeJS.Platform): Promise<boolean> {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    // Windows also answers EPERM for PIDs it no longer runs (#61230); a complete table settles it.
    if (code === 'EPERM' && platform === 'win32') {
      const rows = isWindowsProcessStartTimeAvailable({ requireCompleteWalk: true })
        ? await readFreshWindowsIdentities()
        : null
      return rows?.some((row) => row.pid === pid) ?? true
    }
    // Only ESRCH proves absence; permissions and transient failures remain inconclusive.
    return code !== 'ESRCH'
  }
}

async function readLinuxProcess(
  pid: number
): Promise<(ProcessObservation & { ppid: number }) | null> {
  try {
    const [stat, systemStat] = await Promise.all([
      readFile(`/proc/${pid}/stat`, 'utf-8'),
      readFile('/proc/stat', 'utf-8')
    ])
    // /proc comm may contain spaces; parse starttime (field 22) after its closing parenthesis.
    const fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ')
    const ticks = Number(fields[19])
    const bootTimeSeconds = Number(/^btime\s+(\d+)$/m.exec(systemStat)?.[1])
    if (!Number.isFinite(ticks) || !Number.isFinite(bootTimeSeconds)) {
      return null
    }
    return {
      startTimeMs: Math.round(bootTimeSeconds * 1000 + (ticks / 100) * 1000),
      ppid: Number(fields[1]),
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
    if (result.timedOut || result.code !== 0) {
      return observed
    }
    for (const line of result.stdout.split('\n')) {
      // A row without its state must not match: lstart's weekday (`Thu`) is no state.
      const match = /^\s*(\d+)\s+([A-Z?][A-Zs<+]*)\s+(.+?)\s*$/.exec(line)
      if (!match) {
        continue
      }
      const pid = Number(match[1])
      const stat = match[2]
      const startTimeMs = Date.parse(match[3])
      if (Number.isSafeInteger(pid) && Number.isFinite(startTimeMs)) {
        // E is XNU's P_WEXIT: exit is committed. Plain U can still return from I/O.
        observed.set(pid, { startTimeMs, exited: stat.startsWith('Z') || stat.includes('E') })
      }
    }
  } catch {
    // A missing process table is unknown, never evidence that every owner exited.
  }
  return observed
}

/** Identity-only reads avoid per-process command-line OpenProcess calls; null when unreadable. */
function readFreshWindowsIdentities() {
  return readWindowsProcessIdentityTableFresh().catch(() => null)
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
  // Without creation-time capability, a full native scan would only return null.
  if (platform !== 'win32' || unique.size === 0 || !isWindowsProcessStartTimeAvailable()) {
    return observed
  }
  // A missing process table is unknown, never evidence that every owner exited.
  for (const { pid, creationTimeMs } of (await readFreshWindowsIdentities()) ?? []) {
    if (unique.has(pid) && creationTimeMs !== undefined) {
      observed.set(pid, { startTimeMs: creationTimeMs, exited: false })
    }
  }
  return observed
}

async function readProcessObservation(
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

/** A provider may reuse a conversation id, but old or reparented shells are not descendants of its new host.
 *  Advisory only: `callerPid` is request-supplied and not attested by the runtime IPC transport. It
 *  narrows callers already authorized as local-cli with the 32-byte, 0600 session token; it is not
 *  proof of the sending process's identity against a same-user token reader. */
export async function bindDescendantCaller(
  hostPid: number
): Promise<(pid: number) => Promise<boolean>> {
  const hostStartedAt = await readProcessStartTimeMs(hostPid)
  if (hostStartedAt === null) {
    throw new Error('The process hosting this chat has no observable creation time')
  }
  return async (callerPid) => {
    try {
      const rows = process.platform === 'linux' ? null : await readCallerProcessTree()
      let pid = callerPid
      let childStartedAt = Infinity
      for (let depth = 0; pid > 1 && depth < 32; depth++) {
        const row = rows ? rows.get(pid) : await readLinuxProcess(pid)
        if (
          !row ||
          row.exited ||
          row.startTimeMs === undefined ||
          row.startTimeMs > childStartedAt
        ) {
          return false
        }
        if (pid === hostPid) {
          return depth > 0 && row.startTimeMs === hostStartedAt
        }
        childStartedAt = row.startTimeMs
        pid = row.ppid
      }
    } catch {
      // An unreadable or incomplete process tree isn't caller evidence.
    }
    return false
  }
}

async function readCallerProcessTree(): Promise<
  Map<number, { ppid: number; startTimeMs: number | undefined; exited: boolean }>
> {
  if (process.platform === 'win32') {
    const rows = await readFreshWindowsIdentities()
    return new Map(
      rows?.map(({ pid, ppid, creationTimeMs }) => [
        pid,
        { ppid, startTimeMs: creationTimeMs, exited: false }
      ])
    )
  }
  const { rows } = await readFreshProcessTable()
  return new Map(
    rows.map(({ pid, ppid, startedAt, zombie }) => [
      pid,
      {
        ppid,
        startTimeMs: Date.parse(startedAt),
        exited: zombie === true
      }
    ])
  )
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
    .filter((identity) => identity.processStartTimeMs !== null)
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

export async function probeAgentSessionProcessIdentity(args: {
  identity: AgentSessionProcessIdentity
  deps?: AgentSessionProcessProbeDeps
}): Promise<AgentSessionOwnerProbe> {
  const { identity } = args
  const deps = args.deps ?? {}
  const platform = deps.platform ?? process.platform
  const isPidPresent =
    deps.isPidPresent?.(identity.pid) ?? (await defaultIsPidPresent(identity.pid, platform))
  if (!isPidPresent) {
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
  if (identity.processStartTimeMs !== null) {
    const readProcess = deps.readProcess ?? readProcessObservation
    const observed = await readProcess(identity.pid, platform).catch(() => null)
    if (observed) {
      if (
        Math.abs(observed.startTimeMs - identity.processStartTimeMs) >
        PROCESS_START_TIME_TOLERANCE_MS
      ) {
        if (matchedOn.includes('spawn-token')) {
          // Contradictions cannot prove a token-authenticated child dead.
          return { outcome: 'indeterminate', reason: 'process identity evidence contradicted' }
        }
        return { outcome: 'identity-mismatch', field: 'process-start-time' }
      }
      if (observed.exited) {
        return { outcome: 'exit-observed' }
      }
      matchedOn.push('process-start-time')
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
