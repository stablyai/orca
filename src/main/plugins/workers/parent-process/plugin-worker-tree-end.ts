import type { ChildProcess } from 'node:child_process'
import { windowsJobObjectApi } from '../../../windows/windows-job-object'
import { terminateWindowsProcessTree } from '../../../pty/process-retirement/windows-process-tree-kill'

const WINDOWS_TREE_END_TIMEOUT_MS = 1_000

/** Ends everything in it, also what outlived its parent. */
export type PluginWorkerJob = { end: () => boolean }

/** On Windows the worker and what it starts share a job, which Windows ends with Orca, however Orca
 *  goes. Null when there is none; then only the tree of a living worker can be ended. */
export function createPluginWorkerJob(child: ChildProcess): PluginWorkerJob | null {
  const api = windowsJobObjectApi()
  if (!api || child.pid === undefined) {
    return null
  }
  let job: unknown = null
  try {
    job = api.createKillOnCloseJob(false)
    if (!job || !api.assignProcessToJob(job, child.pid)) {
      return null
    }
  } catch {
    return null
  }
  let isEnded = false
  return {
    end: () => {
      isEnded ||= api.terminateJob(job)
      return isEnded
    }
  }
}

/** Ends a worker and what it started. Elsewhere than on Windows its exit reaps the group. */
export async function endPluginWorkerTree(
  child: ChildProcess,
  job: PluginWorkerJob | null
): Promise<void> {
  if (process.platform === 'win32' && child.pid !== undefined && !job?.end()) {
    // Before the root: Windows finds children only while their parent is alive.
    await terminateWindowsProcessTree(child.pid, {
      site: 'plugin-worker-close',
      timeoutMs: WINDOWS_TREE_END_TIMEOUT_MS
    }).catch(() => false)
  }
  child.kill('SIGKILL')
}

/** Ends what an exited group leader left running, so its connection cannot outlive it. */
export function reapPluginWorkerGroup(child: ChildProcess, job: PluginWorkerJob | null): void {
  job?.end()
  if (process.platform === 'win32' || !child.pid) {
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    // ESRCH: nothing was left.
  }
}
