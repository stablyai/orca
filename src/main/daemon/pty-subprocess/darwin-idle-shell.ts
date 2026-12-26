import { basename } from 'node:path'
import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import { readShellProcessReadiness } from '../../../shared/terminal/pty/native-process/shell-process-readiness'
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
  const shells = rows?.filter(
    (row) => basename(commandExecutable(row.command)) === basename(shellPath)
  )
  // Only login(1) wraps the shell as its child; a shell's own child is a nested one.
  const shell =
    shells?.find((row) => row.pid === proc.pid) ?? shells?.find((row) => row.ppid === proc.pid)
  const aloneInFront =
    !!rows &&
    !!shell &&
    shell.tpgid === shell.pid &&
    !shell.stat.includes('T') &&
    rows.every(
      (row) => row.pid === shell.pid || (row.pgid !== shell.pid && !row.stat.includes('T'))
    )
  if (!aloneInFront) {
    return false
  }
  // A pty relay exec'd over the shell keeps its argv[0] and hides programs on an inner pty (#25586).
  const running = await readShellProcessReadiness(shell.pid).catch(() => null)
  return isShellProcess(running?.executablePath ?? '')
}
