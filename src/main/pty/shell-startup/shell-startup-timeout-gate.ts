import { recognizeAgentProcessFromCommandLine } from '../../../shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '../../../shared/process-observation/tables/process-table-snapshot'
import {
  createPtySlaveLineEditorProbe,
  type PtySlaveLineEditorState
} from '../../../shared/terminal/pty/native-process/pty-slave-line-discipline-echo'
import { commandExecutable } from '../../providers/foreground/agent-process'
import { readPtyTerminalRows } from '../process-retirement/terminal-process-rows'

const HOLD_POLL_MS = 2_000
export const STARTUP_COMMAND_HOLD_MAX_MS = 120_000

/** null: the probe cannot tell (no ps/stty, or it failed); a first-probe null sends as before the gate existed. */
export type ShellForegroundOwnership =
  | { owned: true; atShellPrompt?: boolean }
  | { owned: false; foreground: string; reason: string }
  | null

export type ShellForegroundProbe = () => Promise<ShellForegroundOwnership>
export type StartupTimeoutGate = { cancel(): void }

const isActiveForeground = (row: ProcessTableRow): boolean =>
  row.stat.includes('+') && !/[TZ]/.test(row.stat)

const processName = (command: string): string =>
  (unreadableArgvName(command) ?? commandExecutable(command))
    .replace(/^-/, '')
    .split(/[\\/]/)
    .pop()
    ?.toLowerCase() || 'unknown'

export function classifyShellForeground(
  rows: readonly ProcessTableRow[] | null,
  state: PtySlaveLineEditorState
): ShellForegroundOwnership {
  if (!rows || state === 'unknown' || state === 'unavailable') {
    return null
  }
  const foreground = rows.filter(isActiveForeground)
  const nonShell = foreground.find(
    (row) =>
      !isShellProcess(processName(row.command)) ||
      recognizeAgentProcessFromCommandLine(row.command) !== null
  )
  // Login, read and password prompts are canonical or echoing; relays and full-screen programs are raw and quiet.
  if (state === 'line-editor' || state === 'raw-quiet') {
    return { owned: true, atShellPrompt: foreground.length > 0 && !nonShell }
  }
  if (nonShell) {
    return {
      owned: false,
      foreground: processName(nonShell.command),
      reason: 'non_shell_foreground'
    }
  }
  return foreground[0]
    ? {
        owned: false,
        foreground: processName(foreground[0].command),
        reason: 'shell_reading_input'
      }
    : { owned: false, foreground: 'none', reason: 'no_foreground' }
}

function createPosixProbe(
  rootPid: number,
  slavePath: string | undefined
): ShellForegroundProbe | null {
  const probeState = createPtySlaveLineEditorProbe(slavePath)
  if (!probeState || !slavePath) {
    return null
  }
  return async () => {
    const [rows, state] = await Promise.all([readPtyTerminalRows(slavePath, rootPid), probeState()])
    return classifyShellForeground(rows, state)
  }
}

/** On shell-ready timeout, send only once a shell owns the PTY; give up after STARTUP_COMMAND_HOLD_MAX_MS. */
export function gateStartupCommandOnTimeout(options: {
  rootPid: number
  slavePath: string | undefined
  probe?: ShellForegroundProbe | null
  /** atShellPrompt: a probe saw the shell itself own the raw PTY, so typed-ahead text can be cleared. */
  onReady: (atShellPrompt: boolean) => void
  onHeld: (details: { foreground: string; reason: string }) => void
  onExpired: () => void
}): StartupTimeoutGate | null {
  const probe =
    options.probe !== undefined
      ? options.probe
      : createPosixProbe(options.rootPid, options.slavePath)
  if (!probe) {
    options.onReady(false)
    return null
  }
  let cancelled = false
  let polls = 0
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  const cancel = (): void => {
    cancelled = true
    if (pollTimer) {
      clearTimeout(pollTimer)
    }
  }
  const check = async (): Promise<void> => {
    const result = await probe().catch(() => null)
    if (cancelled) {
      return
    }
    // Fail open only on the first probe; a transient failure mid-hold must not type into a login prompt.
    if (result?.owned || (!result && polls === 0)) {
      cancel()
      options.onReady(result?.atShellPrompt === true)
      return
    }
    if (result && polls === 0) {
      options.onHeld({ foreground: result.foreground, reason: result.reason })
    }
    if (++polls > STARTUP_COMMAND_HOLD_MAX_MS / HOLD_POLL_MS) {
      cancel()
      options.onExpired()
      return
    }
    pollTimer = setTimeout(() => void check(), HOLD_POLL_MS)
  }
  void check()
  return { cancel }
}
