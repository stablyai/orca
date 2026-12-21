import { readFileSync } from 'node:fs'
import type { AgentProcessIdentity } from '../../../../shared/agent-status/process/agent-process-presence'

/** When a finish mark reached noteCommandFinished, on the Linux boot clock process start times are counted on.
 *  It can trail the real stop by the stream's delay, so a same-type agent started in that gap still dates before it
 *  and can merge with an earlier stop that has no process identity. */
export type StopMoment = { uptimeTicks?: number }

/** Linux reports start times in USER_HZ ticks, 100 on every architecture Node runs on. */
const LINUX_TICKS_PER_SECOND = 100

export function stopMomentNow(): StopMoment {
  if (process.platform !== 'linux') {
    return {}
  }
  try {
    // Read by finishMarkMoment as the mark arrives, so no later start can date before it; os.uptime() is whole
    // seconds on Bun.
    const parts = /^(\d+)\.(\d{2})\s/.exec(readFileSync('/proc/uptime', 'utf8'))
    return parts
      ? { uptimeTicks: Number(parts[1]) * LINUX_TICKS_PER_SECOND + Number(parts[2]) }
      : {}
  } catch {
    return {}
  }
}

/** Whether the process provably started before the moment. No proof keeps two stopped jobs apart: a hold left
 *  after its agent exits refuses one Resume, while a merged one could offer a Resume of a session still stopped.
 *  Only Linux has proof: macOS and Windows date starts on the wall clock, which a clock step can move. */
export function agentProcessStartedBefore(
  identity: AgentProcessIdentity,
  moment: StopMoment
): boolean {
  if (identity.platform !== 'linux' || process.platform !== 'linux') {
    return false
  }
  // Start ticks and uptime both count the boot clock in hundredths, which no wall-clock step moves.
  const ticks = /^[^:]+:(\d+)$/.exec(identity.startTime)?.[1]
  return (
    ticks !== undefined && moment.uptimeTicks !== undefined && Number(ticks) < moment.uptimeTicks
  )
}
