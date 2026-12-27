import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '#shared/process-observation/tables/process-table-snapshot'
import { classifyClaudeArgv } from '#shared/agent-status/title/claude-cli-argv-classification'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

const CLAUDE_VERSION_FILE_RE = /^(?:\S*\/)?claude\/versions\/\d+\.\d+\.\d+(?:\s|$)/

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

/** Whether an interactive Claude, `hookedPid` or else its installer's version file, started the job in front.
 *  Everything else in that job must be its child: a pager beside it or a program around it could take the input. */
export function claudeHoldsTerminal(
  rows: readonly ProcessTableRow[],
  rootPid: number,
  hookedPid: number | undefined
): boolean {
  const group = rows.find((row) => row.pid === rootPid)?.tpgid
  const front = rows.filter((row) => row.pgid === group)
  const claude = front.find((row) =>
    hookedPid ? row.pid === hookedPid : CLAUDE_VERSION_FILE_RE.test(row.command)
  )
  // ps drops quotes, so read plain words: neither an apostrophe nor a `--` in a prompt may hide a later `-p`.
  const args = (claude?.command ?? '').split(/\s+/).filter((word) => word !== '--')
  return (
    !!claude &&
    !/[TZ]/.test(claude.stat) &&
    classifyClaudeArgv(args.slice(1)) === 'interactive-session' &&
    front.every((row) => row === claude || front.some(({ pid }) => pid === row.ppid))
  )
}
