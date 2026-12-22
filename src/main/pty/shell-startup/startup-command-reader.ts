import { basename } from 'node:path'
import { unreadableArgvName } from '../../../shared/process-observation/tables/process-table-snapshot'
import { createPtySlaveLineEditorProbe } from '../../../shared/terminal/pty/native-process/pty-slave-line-discipline-echo'
import { commandExecutable } from '../../providers/foreground/agent-process'
import { readPtyTerminalRows } from '../process-retirement/terminal-process-rows'

// These read their prompt in the terminal's own line mode, which otherwise means a login, password or rc-file question.
const LINE_MODE_SHELLS = new Set(['sh', 'dash', 'ksh', 'mksh'])

/** What reads the terminal now, and whether typing a command into it is safe. `unknown` when the host cannot tell. */
export type StartupCommandReader = { typing: 'safe' | 'unsafe' | 'unknown'; program?: string }

/** One look at the terminal when a shell never reported ready. `shellPid` is kept across `exec`. */
export async function readStartupCommandReader(args: {
  slavePath: string | undefined
  shellPath: string | undefined
  shellPid: number | null
  rootPid: number
}): Promise<StartupCommandReader> {
  const probe = createPtySlaveLineEditorProbe(args.slavePath)
  if (!probe || !args.slavePath) {
    return { typing: 'unknown' }
  }
  const [rows, mode] = await Promise.all([
    readPtyTerminalRows(args.slavePath, args.shellPid ?? args.rootPid),
    probe()
  ])
  const foreground = rows?.filter((row) => row.pgid !== undefined && row.pgid === row.tpgid)
  const reader = foreground?.find((row) => row.pid === row.pgid) ?? foreground?.[0]
  if (!reader || mode === 'unknown' || mode === 'unavailable') {
    return { typing: 'unknown' }
  }
  const program = basename(
    unreadableArgvName(reader.command) ?? commandExecutable(reader.command)
  ).replace(/^-/, '')
  const replacedShell = program !== basename(args.shellPath ?? '')
  const safe =
    mode === 'line-editor' ||
    // fish, tmux and full-screen programs. The original shell in this mode is still reading a one-key question.
    (mode === 'raw-quiet' && replacedShell) ||
    (mode === 'other' && reader.pid === args.shellPid && LINE_MODE_SHELLS.has(program))
  return { typing: safe ? 'safe' : 'unsafe', program }
}
