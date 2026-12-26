import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import type { ChildProcess } from 'node:child_process'
import type { WindowsHostInteractiveLoginSpawn } from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import { recordSelfInitiatedTreeKill } from '../../crash-reporting/process-exits/self-initiated-tree-kill-log'
import { terminateWindowsProcessTree } from '../../pty/process-retirement/windows-process-tree-kill'

export function terminateClaudeProcess(
  child: ChildProcess,
  interactiveLogin: WindowsHostInteractiveLoginSpawn | null,
  afterKill: () => void
): void {
  if (process.platform === 'win32') {
    // The login tree belongs to the relayed PID, not the wrapper.
    const resolveTerminationPid = interactiveLogin?.waitForTerminationPid
      ? interactiveLogin.waitForTerminationPid()
      : Promise.resolve(
          interactiveLogin?.getTerminationPid?.() ??
            (childProcessHasExited(child) ? null : (child.pid ?? null))
        )
    void resolveTerminationPid
      .then(async (windowsTerminationPid) => {
        const ended =
          windowsTerminationPid !== null &&
          (await terminateWindowsProcessTree(windowsTerminationPid, {
            site: 'claude-account-login-teardown'
          }))
        if (!ended) {
          child.kill()
        }
        afterKill()
      })
      .catch(() => {
        child.kill()
        afterKill()
      })
    return
  }
  if (child.pid) {
    let signaledGroup = false
    try {
      process.kill(-child.pid)
      signaledGroup = true
    } catch {
      // Fall back to the direct child when group signaling fails.
    }
    if (signaledGroup) {
      recordSelfInitiatedTreeKill({
        pid: child.pid,
        site: 'claude-account-login-teardown',
        scope: 'posix-process-group'
      })
      afterKill()
      return
    }
  }
  child.kill()
  afterKill()
}
