import type * as pty from 'node-pty'
import { confirmDarwinIdleShell } from './darwin-idle-shell'
import { confirmLinuxIdleShell } from './linux-idle-shell'
import { ptyShellProcessId } from '../../windows/windows-pty-job'
import { confirmShellForegroundProcess } from '../../providers/foreground/agent-process'
import { readWindowsPtyJobProcessIdsAsync } from '../../providers/foreground/windows/pty-job-membership'

/** Require fresh execution-host inspection; cached foreground state is insufficient. */
export async function confirmPtyShellForeground(
  args: {
    process: pty.IPty
    shellPath: string | undefined
    isDead: () => boolean
  },
  context?: 'idle'
): Promise<boolean> {
  if (args.isDead() || !args.process.pid) {
    return false
  }
  if (context === 'idle' && process.platform === 'linux') {
    return (
      !!args.shellPath &&
      (await confirmLinuxIdleShell(args.process.pid, args.shellPath)) &&
      !args.isDead()
    )
  }
  if (context === 'idle' && process.platform === 'darwin') {
    return (
      !!args.shellPath &&
      (await confirmDarwinIdleShell(args.process, args.shellPath)) &&
      !args.isDead()
    )
  }
  const confirmed = await confirmShellForegroundProcess(
    ptyShellProcessId(args.process),
    args.shellPath,
    process.platform === 'win32'
      ? { readWindowsPtyJobProcessIds: () => readWindowsPtyJobProcessIdsAsync(args.process) }
      : {}
  )
  return !args.isDead() && confirmed
}
