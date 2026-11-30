import { execFile } from 'node:child_process'

const KERNEL_LOG_READ_TIMEOUT_MS = 3_000
const OOM_KILL_LINE = /out of memory|oom-kill|killed process/i

/** Whether the kernel log reports an out-of-memory kill since `sinceMs`. Linux only; a log this user may not
 *  read (no systemd-journal or adm group) proves nothing, so the answer is then false. */
export function readKernelOomKillSince(sinceMs: number): Promise<boolean> {
  if (process.platform !== 'linux') {
    return Promise.resolve(false)
  }
  const since = `@${Math.floor(sinceMs / 1000)}`
  return new Promise((resolve) => {
    execFile(
      'journalctl',
      ['-k', '-q', '--no-pager', '-o', 'cat', '-S', since],
      { timeout: KERNEL_LOG_READ_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (error, stdout) => resolve(!error && OOM_KILL_LINE.test(stdout))
    )
  })
}
