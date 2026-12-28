import type { ChildProcess } from 'node:child_process'
import { terminateWindowsProcessTree } from '../../../pty/process-retirement/windows-process-tree-kill'

const WINDOWS_TREE_END_TIMEOUT_MS = 1_000

/** Ends a worker that ignored its shutdown. Elsewhere than on Windows its exit reaps the group. */
export async function endPluginWorkerTree(child: ChildProcess): Promise<void> {
  if (process.platform === 'win32' && child.pid !== undefined) {
    // Before the root: Windows finds children only while their parent is alive.
    await terminateWindowsProcessTree(child.pid, {
      site: 'plugin-worker-close',
      timeoutMs: WINDOWS_TREE_END_TIMEOUT_MS
    }).catch(() => false)
  }
  child.kill('SIGKILL')
}

/** Ends what an exited group leader left running, so its connection cannot outlive it. */
export function reapPluginWorkerGroup(child: ChildProcess): void {
  if (process.platform === 'win32' || child.pid === undefined) {
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    // ESRCH: nothing was left.
  }
}
