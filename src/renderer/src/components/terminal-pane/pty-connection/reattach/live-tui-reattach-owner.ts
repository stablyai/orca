import { isShellProcess } from '../../../../../../shared/agent-status/process/shell-process-detection'
import { withTimeout } from '../../../../../../shared/concurrency/promise-timeout-fallback'
import { isRemoteExecutionHostPtyId } from '../../../../../../shared/execution-host/remote-execution-host-pty-id'
import {
  POST_REPLAY_DEAD_TUI_RESET,
  POST_REPLAY_LIVE_AGENT_SNAPSHOT_RESET,
  POST_REPLAY_LIVE_SNAPSHOT_RESET,
  POST_REPLAY_REATTACH_RESET,
  buildPostReplayLiveTuiReattachReset
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const REATTACH_FOREGROUND_PROCESS_DEADLINE_MS = 250

export function isNonShellForegroundProcess(processName: string | null | undefined): boolean {
  return (
    typeof processName === 'string' && processName.trim().length > 0 && !isShellProcess(processName)
  )
}

export function isShellForegroundProcess(processName: string | null | undefined): boolean {
  return (
    typeof processName === 'string' && processName.trim().length > 0 && isShellProcess(processName)
  )
}

export async function readReattachForegroundProcess(ptyId: string): Promise<string | null> {
  try {
    if (isRemoteExecutionHostPtyId(ptyId)) {
      const inspection = await inspectRuntimeTerminalProcess(ptyId)
      return inspection.foregroundProcess
    }
    const readForegroundProcess = window.api?.pty?.getForegroundProcess
    if (typeof readForegroundProcess !== 'function') {
      return null
    }
    const processName = await readForegroundProcess(ptyId)
    return typeof processName === 'string' ? processName : null
  } catch {
    return null
  }
}

export function probeReattachForegroundProcess(ptyId: string): Promise<string | null> {
  return withTimeout(
    readReattachForegroundProcess(ptyId),
    REATTACH_FOREGROUND_PROCESS_DEADLINE_MS,
    null
  )
}

export function chooseHiddenOutputRestoreReset(args: {
  payload: string
  alternateScreen: boolean
  terminalOwner?: 'shell'
  hasLiveAgent: boolean
  foregroundProcess?: string | null
}): string {
  const shellOwned =
    args.terminalOwner === 'shell' ||
    (isShellForegroundProcess(args.foregroundProcess) && !args.alternateScreen)
  if (shellOwned) {
    return args.alternateScreen ? POST_REPLAY_DEAD_TUI_RESET : POST_REPLAY_REATTACH_RESET
  }
  if (args.hasLiveAgent) {
    return POST_REPLAY_LIVE_AGENT_SNAPSHOT_RESET
  }
  if (isNonShellForegroundProcess(args.foregroundProcess) || args.alternateScreen) {
    return buildPostReplayLiveTuiReattachReset(args.payload)
  }
  return POST_REPLAY_LIVE_SNAPSHOT_RESET
}

export function installLiveTuiReattachOwnership(session: ConnectPanePtySession): void {
  let foregroundProbe: { ptyId: string; processName: string | null } | null = null
  session.commitReattachForegroundProcess = (ptyId: string, processName: string | null): void => {
    foregroundProbe = { ptyId, processName }
  }
  session.reattachForegroundProcessFor = (ptyId: string | null | undefined): string | null => {
    return foregroundProbe && ptyId && foregroundProbe.ptyId === ptyId
      ? foregroundProbe.processName
      : null
  }
}
