import { readFile } from 'node:fs/promises'
import type { AgentProcessIdentity } from '../../../../shared/agent-status/process/agent-process-presence'

/** When a stop was recorded, on each clock a process start time is read against, and on a monotonic one.
 *  `uptimeTicks` arrives a moment later on Linux; until then nothing is proven against it. */
export type StopMoment = { wallMs: number; monotonicMs: number; uptimeTicks?: number }

/** Linux reports start times in USER_HZ ticks, 100 on every architecture Node runs on. */
const LINUX_TICKS_PER_SECOND = 100
const DARWIN_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]
const DARWIN_LSTART = /^\w{3} (\w{3}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/

export function stopMomentNow(): StopMoment {
  const moment: StopMoment = { wallMs: Date.now(), monotonicMs: performance.now() }
  if (process.platform === 'linux') {
    // os.uptime() is whole seconds on some runtimes (Bun); /proc/uptime has the hundredths start ticks count.
    void readFile('/proc/uptime', 'utf8').then(
      (text) => {
        const parts = /^(\d+)\.(\d{2})\s/.exec(text)
        if (parts) {
          moment.uptimeTicks = Number(parts[1]) * LINUX_TICKS_PER_SECOND + Number(parts[2])
        }
      },
      () => {}
    )
  }
  return moment
}

/** Whether the process provably started before the moment. No proof keeps two stopped jobs apart: a hold left
 *  after its agent exits refuses one Resume, while a merged one could offer a Resume of a session still stopped. */
export function agentProcessStartedBefore(
  identity: AgentProcessIdentity,
  moment: StopMoment
): boolean {
  if (identity.platform !== process.platform) {
    return false
  }
  if (identity.platform === 'linux') {
    // Start ticks and uptime both count the boot clock in hundredths, which no wall-clock step moves.
    const ticks = /^[^:]+:(\d+)$/.exec(identity.startTime)?.[1]
    return (
      ticks !== undefined && moment.uptimeTicks !== undefined && Number(ticks) < moment.uptimeTicks
    )
  }
  // A wall clock set back since the stop could date a later start before it; a forward step or sleep cannot.
  if (Date.now() - moment.wallMs < performance.now() - moment.monotonicMs - 1000) {
    return false
  }
  if (identity.platform === 'darwin') {
    // `ps -o lstart=` in UTC and the C locale, as the hook and the probe read it: whole seconds.
    const parts = DARWIN_LSTART.exec(identity.startTime)
    const month = parts ? DARWIN_MONTHS.indexOf(parts[1]) : -1
    return (
      parts !== null &&
      month >= 0 &&
      Date.UTC(+parts[6], month, +parts[2], +parts[3], +parts[4], +parts[5]) + 1000 <= moment.wallMs
    )
  }
  const created = Number(identity.startTime)
  return Number.isSafeInteger(created) && created < moment.wallMs
}
