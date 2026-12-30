/** What to say about a terminal the distro's process list doesn't show; each answer blocks the move. */
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import type { PtyRunningWorkProbe } from '#shared/terminal/pty/lifecycle/pty-running-work-probe'
import type { WslGuestPaneForeground } from './wsl-move-guest-foreground'
import type { WslMoveUnverifiableReason } from '#shared/wsl-move/wsl-move-unverifiable-reason'

export type WslMovePaneTraces = {
  /** Started moments ago, so its shell may not be up yet. */
  isStarting?: (ptyId: string) => boolean
  /** Surely in no tab of any window; false when that can't be told. */
  hasNoTab?: (ptyId: string, paneKey: string) => boolean
}

/** `exited` only means no Windows children: a lone wsl.exe can still run a program in its distro. */
export function mayHideGuestWork(
  { foregroundProcess }: PtyRunningWorkProbe,
  wslDistro: string | null
): boolean {
  // A Windows shell opened in a distro's folder carries the distro too, but has no guest.
  return wslDistro
    ? !isShellProcess(foregroundProcess ?? '')
    : !foregroundProcess || isWslShellName(foregroundProcess)
}

/** Such a Windows shell, busy: its program runs on Windows, so the distro can't know it. */
export function runsWindowsProgram({ verdict, foregroundProcess }: PtyRunningWorkProbe): boolean {
  return verdict === 'live' && Boolean(foregroundProcess) && !isWslShellName(foregroundProcess)
}

export const isWslGuestAnswer = (answer: WslGuestPaneForeground | undefined): boolean =>
  answer !== undefined && answer !== 'unverifiable'

export function explainUnreadableWslMovePane(
  { isStarting, hasNoTab }: WslMovePaneTraces,
  {
    ptyId,
    paneKey,
    failure = 'process_unread',
    windowsProgram
  }: {
    ptyId: string
    paneKey: string
    failure?: WslMoveUnverifiableReason
    windowsProgram: boolean
  }
): WslMoveUnverifiableReason | 'windows-program' {
  if (failure === 'no_shell' && !windowsProgram && isStarting?.(ptyId)) {
    return 'starting'
  }
  const lasts = failure === 'no_shell' || failure === 'shared_key'
  if ((lasts || windowsProgram) && hasNoTab?.(ptyId, paneKey)) {
    return 'no_pane'
  }
  return windowsProgram ? 'windows-program' : failure
}
