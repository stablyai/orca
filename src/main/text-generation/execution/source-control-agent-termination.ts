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
  if (child.terminateProcessTree) {
    try {
      child.kill('SIGKILL')
    } catch {
      // The process may exit between the PID check and kill.
    }
    if (child.terminateProcessTree()) {
      return
    }
  }
  const pid = child.pid
  if (!pid) {
    if (child.ready) {
      try {
        child.kill('SIGKILL')
      } catch {
        // The pending launch may already have settled.
      }
    }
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
