import type { ChildProcess } from 'node:child_process'
import { WindowsKillOnCloseJob } from '../../../windows/windows-kill-on-close-job'
import { terminateWindowsProcessTree } from '../../../pty/process-retirement/windows-process-tree-kill'

const WINDOWS_TREE_END_TIMEOUT_MS = 1_000

/** On Windows the worker and what it starts share a job, which Windows ends with Orca, however Orca
 *  goes. Null when there is none; then only the tree of a living worker can be ended. */
export function createPluginWorkerJob(child: ChildProcess): WindowsKillOnCloseJob | null {
  const job = child.pid === undefined ? null : WindowsKillOnCloseJob.create()
  if (!job || child.pid === undefined || job.assign(child.pid)) {
    return job
  }
  job.terminate()
  return null
}

/** Ends a worker and what it started. Elsewhere than on Windows its exit reaps the group. */
export async function endPluginWorkerTree(
  child: ChildProcess,
  job: WindowsKillOnCloseJob | null
): Promise<void> {
  if (process.platform === 'win32' && child.pid !== undefined && !job?.terminate()) {
    // Before the root: Windows finds children only while their parent is alive.
    await terminateWindowsProcessTree(child.pid, {
      site: 'plugin-worker-close',
      timeoutMs: WINDOWS_TREE_END_TIMEOUT_MS
    }).catch(() => false)
  }
  child.kill('SIGKILL')
}

/** Ends what an exited group leader left running, so its connection cannot outlive it. */
export function reapPluginWorkerGroup(
  child: ChildProcess,
  job: WindowsKillOnCloseJob | null
): void {
  job?.terminate()
  if (process.platform === 'win32' || !child.pid) {
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    // ESRCH: nothing was left.
  }
}
