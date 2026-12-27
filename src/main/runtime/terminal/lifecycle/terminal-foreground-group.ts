import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '#shared/process-observation/tables/process-table-snapshot'
import { classifyClaudeArgv } from '#shared/agent-status/title/claude-cli-argv-classification'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

function isShellCommand(command: string): boolean {
  const executable = command.trim().split(/\s+/, 1)[0]?.replace(/^-/, '') ?? ''
  return isShellProcess(executable.split('/').pop() ?? executable)
}

/** Judge the foreground group: any agent/non-shell counts as agent, shell-only wrappers as shell. Never assume root is shell; macOS uses login. */
export function judgeTerminalForeground(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  agent: TuiAgent | null
): 'agent' | 'shell' | 'unknown' {
  const root = rows.find((row) => row.pid === rootPid)
  const foregroundGroup = root?.tpgid
  if (foregroundGroup === undefined || foregroundGroup <= 0) {
    return 'unknown'
  }
  const front = rows.filter((row) => row.pgid === foregroundGroup)
  // An unrecovered root shell (`su`) prints `(bash)`; typing into it could run the text. Our own exiting `(git)` is no risk.
  const unreadableShell = (row: ProcessTableRow): boolean => {
    const name = unreadableArgvName(row.command)
    return name !== null && isShellProcess(name.replace(/^-/, ''))
  }
  // A blank argv names nothing, so it proves neither shell nor agent.
  if (front.length === 0 || front.some((row) => !row.command.trim() || unreadableShell(row))) {
    return 'unknown'
  }
  return front.some(
    (row) =>
      recognizeAgentProcessFromCommandLine(row.command)?.agent === agent ||
      !isShellCommand(row.command)
  )
    ? 'agent'
    : 'shell'
}

/** Whether process `pid` is an interactive Claude that started the job in front. Everything else there must be its child:
 *  a pager beside it or a program around it could take the input. */
export function claudeHoldsTerminal(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  pid: number
): boolean {
  const group = rows.find((row) => row.pid === rootPid)?.tpgid
  const front = rows.filter((row) => row.pgid === group)
  const command = front.find((row) => row.pid === pid)?.command.trim()
  if (!group || !command || unreadableArgvName(command) !== null) {
    return false
  }
  // ps drops quotes, so read plain words: neither an apostrophe nor a `--` in a prompt may hide a later `-p`.
  const args = command.split(/\s+/).filter((word) => word !== '--')
  return (
    classifyClaudeArgv(args.slice(1)) === 'interactive-session' &&
    front.every((row) => row.pid === pid || front.some((parent) => parent.pid === row.ppid))
  )
}
