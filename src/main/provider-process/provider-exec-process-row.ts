import { runProcess } from '@orca/process-host'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '../../shared/concurrency/deadline-settle-notifier'
import { resolveProviderExecPath } from './provider-exec-path'
import type { ProcessRowRead } from './provider-process-row-read'

/** The tiny helper can read exact Darwin births even when the addon's worker pool cannot. */
export async function readProviderExecProcessRow(
  pid: number,
  deadline: number
): Promise<ProcessRowRead> {
  const timeoutMs = Math.floor(deadline - monotonicNow())
  if (timeoutMs <= 0) {
    return 'unverifiable'
  }
  try {
    const result = await beforeDeadline(
      runProcess({
        program: resolveProviderExecPath('darwin'),
        args: ['--process-row', String(pid)],
        timeoutMs,
        maxOutputBytes: 128
      }),
      deadline
    )
    if (
      result === DEADLINE_PASSED ||
      result.code !== 0 ||
      result.signal !== null ||
      result.timedOut ||
      result.outputTruncated
    ) {
      return 'unverifiable'
    }
    return parseProviderExecProcessRow(pid, result.stdout)
  } catch {
    return 'unverifiable'
  }
}

export function parseProviderExecProcessRow(pid: number, stdout: string): ProcessRowRead {
  if (stdout === 'absent\n') {
    return null
  }
  const m = /^(\d+) (\d+) (\d+) (\d+) (\d{1,6})(?: ([01]))?\n$/.exec(stdout)
  const vals = m ? m.slice(1, 6).map(Number) : []
  const [gotPid, ppid, pgid, sec, usec] = vals
  if (!m || gotPid !== pid || !vals.every(Number.isSafeInteger) || pgid < 1 || usec > 999_999) {
    return 'unverifiable'
  }
  const startedAt = `microsecond:${sec}:${usec}`
  const z = m[6] === '1' ? { zombie: true } : {}
  return { pid, ppid, pgid, startedAt, startResolution: 'microsecond', ...z }
}
