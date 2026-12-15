import { basename } from 'node:path'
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
import {
  listChildProcessIds,
  readShellProcessReadiness
} from '../../../shared/terminal/pty/native-process/shell-process-readiness'
import { commandExecutable } from '../../providers/foreground/agent-process'
import { readPtyTerminalRows } from '../process-retirement/terminal-process-rows'

const INITIAL_HOLD_POLL_MS = 500
const MAX_HOLD_POLL_MS = 2_000

const HOLD_REASONS: Record<
  Exclude<PtySlaveLineEditorState, 'line-editor' | 'raw-quiet'>,
  string
> = {
  'canonical-quiet': 'password_prompt',
  'canonical-echoing': 'canonical_input',
  'raw-echoing': 'echoing_input',
  unknown: 'line_discipline_unknown',
  unavailable: 'line_discipline_unavailable'
}

export type ShellForegroundOwnership =
  | { owned: true }
  | { owned: false; foreground: string; reason: string }

export type ShellForegroundProbe = () => Promise<ShellForegroundOwnership>
export type StartupTimeoutGate = { cancel(): void }

const isActiveForeground = (row: ProcessTableRow): boolean =>
  row.stat.includes('+') && !/[TZ]/.test(row.stat)

const isPromptLineDiscipline = (state: PtySlaveLineEditorState): boolean =>
  state === 'line-editor' || state === 'raw-quiet'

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
  if (!rows) {
    return { owned: false, foreground: 'unknown', reason: 'process_table_unavailable' }
  }
  const foreground = rows.filter(isActiveForeground)
  if (foreground.length === 0) {
    return { owned: false, foreground: 'none', reason: 'no_foreground_process' }
  }
  const nonShell = foreground.find(
    (row) =>
      !isShellProcess(processName(row.command)) ||
      recognizeAgentProcessFromCommandLine(row.command) !== null
  )
  if (nonShell) {
    return {
      owned: false,
      foreground: processName(nonShell.command),
      reason: 'non_shell_foreground'
    }
  }
  return state === 'line-editor' || state === 'raw-quiet'
    ? { owned: true }
    : { owned: false, foreground: processName(foreground[0]!.command), reason: HOLD_REASONS[state] }
}

// A PTY relay (e.g. kiro-cli-term) runs the shell on an inner PTY while holding the outer PTY raw.
async function hasRelayedShellAtPrompt(
  rows: readonly ProcessTableRow[],
  outerSlavePath: string
): Promise<boolean> {
  for (const row of rows.filter(isActiveForeground)) {
    for (const childPid of await listChildProcessIds(row.pid).catch(() => [])) {
      const child = await readShellProcessReadiness(childPid).catch(() => null)
      const innerState =
        child?.foreground &&
        child.ttyPath &&
        child.ttyPath !== outerSlavePath &&
        isShellProcess(basename(child.executablePath))
          ? await createPtySlaveLineEditorProbe(child.ttyPath)?.()
          : undefined
      if (innerState && isPromptLineDiscipline(innerState)) {
        return true
      }
    }
  }
  return false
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
    const [rows, state] = await Promise.all([
      readPtyTerminalRows(slavePath, rootPid),
      probeState().catch(() => 'unknown' as const)
    ])
    const verdict = classifyShellForeground(rows, state)
    if (
      !verdict.owned &&
      verdict.reason === 'non_shell_foreground' &&
      isPromptLineDiscipline(state) &&
      rows &&
      (await hasRelayedShellAtPrompt(rows, slavePath))
    ) {
      return { owned: true }
    }
    return verdict
  }
}

export function gateStartupCommandOnTimeout(options: {
  rootPid: number
  slavePath: string | undefined
  probe?: ShellForegroundProbe | null
  onReady: () => void
  onHeld: (details: { foreground: string; reason: string }) => void
  pollIntervalMs?: number
}): StartupTimeoutGate | null {
  const probe =
    options.probe !== undefined
      ? options.probe
      : createPosixProbe(options.rootPid, options.slavePath)
  if (!probe) {
    options.onReady()
    return null
  }
  let cancelled = false
  let reportedHeld = false
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let delayMs = options.pollIntervalMs ?? INITIAL_HOLD_POLL_MS
  const cancel = (): void => {
    cancelled = true
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }
  const check = async (): Promise<void> => {
    const result = await probe().catch((): ShellForegroundOwnership => ({
      owned: false,
      foreground: 'unknown',
      reason: 'probe_error'
    }))
    if (cancelled) {
      return
    }
    if (result.owned) {
      cancel()
      options.onReady()
      return
    }
    if (!reportedHeld) {
      reportedHeld = true
      options.onHeld({ foreground: result.foreground, reason: result.reason })
    }
    const nextDelay = delayMs
    delayMs = Math.min(delayMs * 2, Math.max(MAX_HOLD_POLL_MS, nextDelay))
    pollTimer = setTimeout(() => {
      pollTimer = null
      void check()
    }, nextDelay)
  }
  void check()
  return { cancel }
}
