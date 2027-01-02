import { readFileSync, readlinkSync } from 'node:fs'
import { hasErrorCode } from '../../../../src/shared/errors/errno-code'
import { ORCAD_LOCK_FRESH_MS } from '../../../../src/main/orcad/instance-lock/orcad-lock-clone-machine'
import { parseLinuxStartTicks } from '../../../../src/main/orcad/instance-lock/parse-linux-start-ticks'

/** Mirrors `pidWasReused` of `buildPosixOwnerAdmissionProbeScript`. A second server on one profile is worse than a late one, so any doubt reads as "the owner lives". */
export function orcadLockPidWasReused(
  pid: number,
  record: {
    bootId?: unknown
    linuxStartTicks?: unknown
    linuxPidNs?: unknown
    startedAtMs?: unknown
    acquiredAt?: unknown
  },
  refreshedAt: number,
  hostBootId: string | null
): boolean {
  try {
    const recorded = record.linuxStartTicks
    if (
      hostBootId === null ||
      record.bootId !== hostBootId ||
      typeof recorded !== 'string' ||
      !/^\d+$/.test(recorded) ||
      typeof record.startedAtMs !== 'number' ||
      typeof record.acquiredAt !== 'string' ||
      readlinkSync('/proc/self/ns/pid') !== `pid:${String(record.linuxPidNs)}` ||
      !sharesTimeNamespace(pid)
    ) {
      return false
    }
    const ticks = parseLinuxStartTicks(readFileSync(`/proc/${String(pid)}/stat`, 'utf8')) ?? ''
    const bootAt =
      Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1] ?? Number.NaN) * 1000
    const startedAt = (value: string) => bootAt + Number(value) * 10
    const seenAt = Math.max(refreshedAt, Date.parse(record.acquiredAt))
    return (
      /^\d+$/.test(ticks) &&
      ticks !== recorded &&
      // Equal unless the clock was set since, and then the lock's age means nothing.
      Math.abs(startedAt(recorded) - record.startedAtMs) <= 1500 &&
      startedAt(ticks) > seenAt + 1500 &&
      Date.now() - seenAt > ORCAD_LOCK_FRESH_MS
    )
  } catch {
    return false
  }
}

/** Start times read from another time namespace are shifted. */
function sharesTimeNamespace(pid: number): boolean {
  let own: string
  try {
    own = readlinkSync('/proc/self/ns/time')
  } catch (error) {
    // Kernels before 5.6 have none.
    return hasErrorCode(error, 'ENOENT')
  }
  return readlinkSync(`/proc/${String(pid)}/ns/time`) === own
}
