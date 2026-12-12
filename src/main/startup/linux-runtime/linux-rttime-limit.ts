import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

// Why: at 0 the kernel kills any thread with a CPU timer armed (SIGXCPU at soft, SIGKILL at hard) and unprivileged code can't raise the hard limit (#29745).
export type ZeroRtTimeLimit = { soft: string; hard: string }

function readProcLimits(platform: NodeJS.Platform, limitsPath: string): string | null {
  if (platform !== 'linux') {
    return null
  }
  try {
    return readFileSync(limitsPath, 'utf8')
  } catch {
    return null
  }
}

/** Raw RLIMIT_RTTIME bounds (us or "unlimited") when either is 0; null otherwise, unreadable, or off Linux. */
export function readZeroRtTimeLimit(
  platform: NodeJS.Platform = process.platform,
  limitsPath = '/proc/self/limits'
): ZeroRtTimeLimit | null {
  const limits = readProcLimits(platform, limitsPath)
  const [, soft, hard] = (limits && /^Max realtime timeout\s+(\S+)\s+(\S+)/m.exec(limits)) || []
  return soft === '0' || hard === '0' ? { soft, hard } : null
}

/** Async version for startup so checking /proc/self/limits neither blocks the main thread nor loads main-lazy-misc. */
export async function readZeroRtTimeLimitAsync(
  platform: NodeJS.Platform = process.platform,
  limitsPath = '/proc/self/limits'
): Promise<ZeroRtTimeLimit | null> {
  if (platform !== 'linux') {
    return null
  }
  try {
    const limits = await readFile(limitsPath, 'utf8')
    const [, soft, hard] = /^Max realtime timeout\s+(\S+)\s+(\S+)/m.exec(limits) ?? []
    return soft === '0' || hard === '0' ? { soft, hard } : null
  } catch {
    return null
  }
}

/** True when RLIMIT_RTPRIO lets this process (or a later setrlimit) make threads SCHED_RR/FIFO. */
export function allowsRealtimePriority(
  platform: NodeJS.Platform = process.platform,
  limitsPath = '/proc/self/limits'
): boolean {
  const limits = readProcLimits(platform, limitsPath)
  const [, soft, hard] = (limits && /^Max realtime priority\s+(\S+)\s+(\S+)/m.exec(limits)) || []
  return (soft !== undefined && soft !== '0') || (hard !== undefined && hard !== '0')
}

export type RtPrioOutcome = 'lowered' | 'lowered-partial-tree' | 'not-needed' | 'prlimit-failed'

// Why: the startup breadcrumb rotates out of the 30-entry ring long before a late SIGKILL,
// so process-gone reports read the outcome from here instead.
let startupRtPrioOutcome: RtPrioOutcome | null = null

export function setStartupRtPrioOutcome(outcome: RtPrioOutcome | null): void {
  startupRtPrioOutcome = outcome
}

export function getStartupRtPrioOutcome(): RtPrioOutcome | null {
  return startupRtPrioOutcome
}
