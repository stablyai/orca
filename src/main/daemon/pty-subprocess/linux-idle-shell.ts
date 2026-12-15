import { readdir, readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'

export function isInteractiveShellCommand(shell: string, args: readonly string[]): boolean {
  if (shell === 'bash' && args[0] === '--rcfile' && args.length === 2) {
    return true
  }
  if (shell === 'fish' && args[0] === '-l' && args[1] === '-C' && args.length === 3) {
    return true
  }
  return (
    shell !== '' && isShellProcess(shell) && args.every((arg) => /^(?:-[il]+|--login)$/.test(arg))
  )
}

export async function confirmLinuxIdleShell(
  pid: number,
  shellPath: string,
  purpose?: 'hangup'
): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !shellPath || !isShellProcess(shellPath)) {
    return false
  }
  const root = `/proc/${pid}`
  try {
    // Each thread has its own children list, including any stopped jobs.
    const tasks = await readdir(`${root}/task`)
    if (!tasks.includes(String(pid)) || tasks.length > 32) {
      return false
    }
    const children = await Promise.all(
      tasks.map((tid) => readFile(`${root}/task/${tid}/children`, 'utf8'))
    )
    if (children.some((list) => list.trim() !== '')) {
      return false
    }
    const [cmdline, stat] = await Promise.all([
      readFile(`${root}/cmdline`, 'utf8'),
      readFile(`${root}/stat`, 'utf8')
    ])
    const [argv0, ...args] = cmdline.split('\0', purpose === 'hangup' ? undefined : 1)
    const executable = basename(argv0.replace(/^-/, ''))
    if (
      purpose === 'hangup' &&
      (args.pop() !== '' || !isInteractiveShellCommand(executable, args))
    ) {
      return false
    }
    // /proc stat's parenthesized comm can itself contain spaces and parentheses.
    const end = stat.lastIndexOf(') ')
    const fields = stat.slice(end + 2).split(' ')
    const [state, , pgid, , tty, foregroundGroup] = fields
    const threadCount = Number(fields[17])
    return (
      end > 0 &&
      executable === basename(shellPath) &&
      (state === 'S' || state === 'R') &&
      Number(pgid) > 0 &&
      pgid === foregroundGroup &&
      Number(tty) > 0 &&
      threadCount === tasks.length
    )
  } catch {
    return false
  }
}
