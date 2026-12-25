import { basename } from 'node:path'
import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import { readPtsName } from '../../pty/process-retirement/node-pty-pts-name'
import { readPtyTerminalRows } from '../../pty/process-retirement/terminal-process-rows'
import { commandExecutable } from '../../providers/foreground/agent-process'

/** The pane's own shell must be alone in front: `$(fzf)` runs inside bash's own process group. */
export async function confirmDarwinIdleShell(
  proc: { pid: number },
  shellPath: string
): Promise<boolean> {
  const tty = readPtsName(proc)
  const rows = tty && isShellProcess(shellPath) ? await readPtyTerminalRows(tty, proc.pid) : null
  // login(1) wraps the shell as its child.
  const shell = rows?.find(
    (row) =>
      (row.pid === proc.pid || row.ppid === proc.pid) &&
      basename(commandExecutable(row.command)) === basename(shellPath)
  )
  return (
    !!rows &&
    !!shell &&
    shell.tpgid === shell.pid &&
    rows.every(
      (row) => row.pid === shell.pid || (row.pgid !== shell.pid && !row.stat.includes('T'))
    )
  )
}
