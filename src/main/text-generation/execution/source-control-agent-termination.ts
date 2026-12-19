import { ClaudeRefreshWait } from '../../claude-accounts/runtime-auth/claude-refresh-lock'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { stopSupervisedChildProcess } from '../../provider-process/supervised-child-process-stop'
import { terminateWindowsProcessTree } from '../../pty/process-retirement/windows-process-tree-kill'
import type { SpawnedSourceControlAgentProcess } from '../source-control-text-generation-types'

export const SOURCE_CONTROL_KILL_SITE = 'source-control-text-generation'

export async function killSourceControlAgentProcess(
  child: SpawnedSourceControlAgentProcess
): Promise<void> {
  if (child.supervised) {
    if (!child.pid && !child.ready) {
      return
    }
    await stopSupervisedChildProcess(child, { site: SOURCE_CONTROL_KILL_SITE })
    return
  }
  if (child.claudeRefreshLock && !childProcessHasExited(child)) {
    const refresh = new ClaudeRefreshWait(child.claudeRefreshLock)
    child.once('exit', refresh.cancel)
    child.once('close', refresh.cancel)
    try {
      await refresh.wait()
    } finally {
      child.off('exit', refresh.cancel)
      child.off('close', refresh.cancel)
    }
  }
  const pid = child.pid
  if (!pid) {
    return
  }
  if (process.platform === 'win32' && !childProcessHasExited(child)) {
    // Tree-walk refusal must not release the home lock having killed nothing; root handle kill cannot hit a recycled PID.
    await terminateWindowsProcessTree(pid, { site: SOURCE_CONTROL_KILL_SITE })
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // The process may exit between the PID check and kill.
  }
}
