// Linux ticks/boot ID avoid drifting wall time; Windows uses kernel creation time. Unknown never proves exit.
import { readFileSync, readlinkSync, statSync } from 'node:fs'
import { parseLinuxStartTicks } from './parse-linux-start-ticks'
import {
  getProcessStartedAtMs,
  START_TIME_TOLERANCE_MS,
  startTimesWithinTolerance
} from '../../daemon/endpoint/identity/daemon-process-start-time'
import { readWindowsProcessCreationTime } from '../../windows/windows-process-table'

export type TopodProcessIncarnation = {
  linuxStartTicks: string
  bootId: string
  linuxPidNs?: string
}

/** Older writers omit incarnation fields. */
export type TopodRecordedIdentity = {
  startedAtMs: number | null
  linuxStartTicks?: string
  bootId?: string
  linuxPidNs?: string
  /** Holder POSIX uid (decimal) or Windows username. */
  identity?: string
}

/** Only differs proves PID reuse; unproven means wall-clock drift may explain the mismatch. */
export type TopodProcessIdentityVerdict = 'matches' | 'differs' | 'unknown' | 'unproven'

export type TopodProcessIdentityReaders = {
  startedAtMs?: (pid: number) => number | null
  incarnation?: (pid: number) => TopodProcessIncarnation | null
  ownerUid?: (pid: number) => number | null
  platform?: NodeJS.Platform
}

export function readTopodProcessStartedAtMs(pid: number): number | null {
  return process.platform === 'win32'
    ? readWindowsProcessCreationTime(pid)
    : getProcessStartedAtMs(pid)
}

/** Linux start ticks and boot ID are independent of wall-clock adjustments. */
export function readTopodProcessIncarnation(pid: number): TopodProcessIncarnation | null {
  if (process.platform !== 'linux') {
    return null
  }
  try {
    const linuxStartTicks = parseLinuxStartTicks(readFileSync(`/proc/${pid}/stat`, 'utf8'))
    const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
    let linuxPidNs: string | undefined
    try {
      const link = readlinkSync(`/proc/${pid}/ns/pid`).trim()
      const colon = link.indexOf(':')
      linuxPidNs = colon !== -1 ? link.slice(colon + 1) : link || undefined
    } catch {
      linuxPidNs = undefined
    }
    return linuxStartTicks && /^\d+$/.test(linuxStartTicks) && bootId
      ? { linuxStartTicks, bootId, ...(linuxPidNs ? { linuxPidNs } : {}) }
      : null
  } catch {
    return null
  }
}

/** Non-dumpable Linux processes may appear owned by root. */
export function readTopodProcessOwnerUid(pid: number): number | null {
  try {
    return statSync(`/proc/${pid}`).uid
  } catch {
    return null
  }
}

export function readTopodProcessName(pid: number): string | null {
  try {
    const name = readFileSync(`/proc/${pid}/comm`, 'utf8')
      .trim()
      .replace(/[^\x20-\x7e]/g, '?')
    return name || null
  } catch {
    return null
  }
}

function readLinuxOverflowUid(): number {
  try {
    const uid = Number(readFileSync('/proc/sys/kernel/overflowuid', 'utf8').trim())
    return Number.isSafeInteger(uid) ? uid : 65534
  } catch {
    return 65534
  }
}

/** Different uid proves reuse except root/overflow, which may mask non-dumpable or unmapped owners. */
function ownerProvesAnotherProcess(
  pid: number,
  recorded: TopodRecordedIdentity,
  readers: TopodProcessIdentityReaders
): boolean {
  if (!recorded.identity || !/^\d+$/.test(recorded.identity)) {
    return false
  }
  const owner = (readers.ownerUid ?? readTopodProcessOwnerUid)(pid)
  return (
    owner !== null &&
    owner !== 0 &&
    owner !== Number(recorded.identity) &&
    owner !== readLinuxOverflowUid()
  )
}

export function recordedTopodProcessIncarnation(
  recorded: TopodRecordedIdentity
): TopodProcessIncarnation | null {
  return recorded.linuxStartTicks && recorded.bootId
    ? {
        linuxStartTicks: recorded.linuxStartTicks,
        bootId: recorded.bootId,
        ...(recorded.linuxPidNs ? { linuxPidNs: recorded.linuxPidNs } : {})
      }
    : null
}

export function compareTopodProcessIdentity(
  pid: number,
  recorded: TopodRecordedIdentity,
  readers: TopodProcessIdentityReaders = {}
): TopodProcessIdentityVerdict {
  const expected = recordedTopodProcessIncarnation(recorded)
  if (expected) {
    const actual = (readers.incarnation ?? readTopodProcessIncarnation)(pid)
    if (!actual) {
      return 'unknown'
    }
    return actual.bootId === expected.bootId &&
      actual.linuxStartTicks === expected.linuxStartTicks &&
      (!expected.linuxPidNs || !actual.linuxPidNs || actual.linuxPidNs === expected.linuxPidNs)
      ? 'matches'
      : 'differs'
  }
  const actual = (readers.startedAtMs ?? readTopodProcessStartedAtMs)(pid)
  if (actual === null || recorded.startedAtMs === null) {
    return 'unknown'
  }
  if (startTimesWithinTolerance(actual, recorded.startedAtMs, START_TIME_TOLERANCE_MS)) {
    return 'matches'
  }
  // Only Linux recomputes creation time from a drifting btime.
  if ((readers.platform ?? process.platform) !== 'linux') {
    return 'differs'
  }
  return ownerProvesAnotherProcess(pid, recorded, readers) ? 'differs' : 'unproven'
}
