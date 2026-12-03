/** A foreground candidate leaves no slot PID file, so its journal entry names the exact process. Only that process is ever signaled. */
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { parseLinuxStartTicks } from '../../agent-hooks/installation/locking/managed-hook-owner-identity'
import {
  isProcessAlive,
  readLinuxStat,
  readMacosProcessStartedAtMs
} from '../../daemon/endpoint/identity/daemon-process-inspection'
import {
  START_TIME_TOLERANCE_MS,
  startTimesWithinTolerance
} from '../../daemon/endpoint/identity/daemon-process-start-time'
import type { OrcadRecordedIdentity } from '../../orcad/instance-lock/orcad-process-start-time'

export type OrcadCandidateProcess = { pid: number } & Pick<
  OrcadRecordedIdentity,
  'startedAtMs' | 'linuxStartTicks' | 'bootId'
>

/** Only `exited` proves the journaled process is gone; nothing else was signaled past its identity. */
export type OrcadCandidateStop = 'exited' | 'not-this-process' | 'still-running' | 'unverifiable'

const EXIT_POLL_MS = 100
/** A killed process still needs a moment to leave the process table. */
const KILL_SETTLE_MS = 5_000

/** Linux start ticks and boot id never drift; elsewhere the start time is all there is. Null when neither can be read. */
export async function readOrcadCandidateProcess(
  pid: number
): Promise<OrcadCandidateProcess | null> {
  if (process.platform !== 'linux') {
    const startedAtMs = await readMacosProcessStartedAtMs(pid)
    return startedAtMs === null ? null : { pid, startedAtMs }
  }
  const stat = await readLinuxStat(pid)
  const linuxStartTicks = stat.status === 'present' ? parseLinuxStartTicks(stat.value) : null
  const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '')).trim()
  return linuxStartTicks && bootId ? { pid, startedAtMs: null, linuxStartTicks, bootId } : null
}

async function probe(
  candidate: OrcadCandidateProcess
): Promise<'gone' | 'same' | 'other' | 'unknown'> {
  if (!isProcessAlive(candidate.pid)) {
    return 'gone'
  }
  const stat = process.platform === 'linux' ? await readLinuxStat(candidate.pid) : null
  // A zombie holds no file or lock; only its parent's wait is outstanding.
  if (stat?.status === 'missing' || (stat?.status === 'present' && /\) Z /u.test(stat.value))) {
    return 'gone'
  }
  const now = await readOrcadCandidateProcess(candidate.pid)
  if (!now) {
    return isProcessAlive(candidate.pid) ? 'unknown' : 'gone'
  }
  const same = candidate.linuxStartTicks
    ? now.linuxStartTicks === candidate.linuxStartTicks && now.bootId === candidate.bootId
    : now.startedAtMs !== null &&
      candidate.startedAtMs !== null &&
      startTimesWithinTolerance(now.startedAtMs, candidate.startedAtMs, START_TIME_TOLERANCE_MS)
  return same ? 'same' : 'other'
}

export async function stopRecordedOrcadCandidate(
  candidate: OrcadCandidateProcess,
  killAfterMs: number
): Promise<OrcadCandidateStop> {
  const signal = (name: NodeJS.Signals): void => {
    try {
      process.kill(candidate.pid, name)
    } catch {
      // Gone between the check and the signal.
    }
  }
  const killAt = Date.now() + killAfterMs
  let signaled: NodeJS.Signals | null = null
  // Identity is rechecked every round so a pid reused mid-wait is never signaled.
  for (;;) {
    const state = await probe(candidate)
    if (state === 'gone' || (state === 'other' && signaled)) {
      return 'exited'
    }
    if (state !== 'same') {
      return state === 'other' ? 'not-this-process' : 'unverifiable'
    }
    if (!signaled) {
      signal((signaled = 'SIGTERM'))
    } else if (signaled === 'SIGTERM' && Date.now() >= killAt) {
      signal((signaled = 'SIGKILL'))
    } else if (signaled === 'SIGKILL' && Date.now() >= killAt + KILL_SETTLE_MS) {
      return 'still-running'
    }
    await delay(EXIT_POLL_MS)
  }
}
