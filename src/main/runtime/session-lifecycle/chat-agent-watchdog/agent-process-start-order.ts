import { uptime } from 'node:os'
import type { AgentProcessIdentity } from '../../../../shared/agent-status/process/agent-process-presence'

/** When a stop was recorded, on each clock a process start time is read against. */
export type StopMoment = { wallMs: number; uptimeTicks: number }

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
  return { wallMs: Date.now(), uptimeTicks: Math.round(uptime() * LINUX_TICKS_PER_SECOND) }
}

/** Whether the process provably started before the moment. A start within the same clock step, or one this host
 *  cannot read, is no proof. */
export function agentProcessStartedBefore(
  identity: AgentProcessIdentity,
  moment: StopMoment
): boolean {
  if (identity.platform !== process.platform) {
    return false
  }
  if (identity.platform === 'linux') {
    const ticks = /^[^:]+:(\d+)$/.exec(identity.startTime)?.[1]
    // A second of slack: some runtimes round uptime to whole seconds.
    return ticks !== undefined && Number(ticks) + LINUX_TICKS_PER_SECOND <= moment.uptimeTicks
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
