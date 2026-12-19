import { runProcess } from '@orca/process-host'

const KERNEL_LOG_READ_TIMEOUT_MS = 3_000
const KERNEL_LOG_MAX_BYTES = 256 * 1024
const OOM_KILL_LINE = /out of memory|oom-kill|killed process/i

/** Whether the kernel log reports an out-of-memory kill since `sinceMs`. Linux only; a log this user may not
 *  read (no systemd-journal or adm group) proves nothing, so the answer is then false. */
export async function readKernelOomKillSince(sinceMs: number): Promise<boolean> {
  if (process.platform !== 'linux') {
    return false
  }
  try {
    const result = await runProcess(
      {
        program: 'journalctl',
        args: ['-k', '-q', '--no-pager', '-o', 'cat', '-S', `@${Math.floor(sinceMs / 1000)}`],
        timeoutMs: KERNEL_LOG_READ_TIMEOUT_MS,
        maxOutputBytes: KERNEL_LOG_MAX_BYTES
      },
      'tail'
    )
    return result.code === 0 && OOM_KILL_LINE.test(result.stdout)
  } catch {
    return false
  }
}
