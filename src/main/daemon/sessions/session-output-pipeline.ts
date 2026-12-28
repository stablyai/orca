import type { Session } from './session'
import { SessionShellReadyBarrier } from './session-shell-ready-barrier'
import { SessionOutputPlane } from './session-output-plane'
import { TerminalShellRecoveryBarrier } from '../shell-readiness/terminal-shell-recovery-barrier'
import { release } from 'node:os'
import type { SessionOptions } from './session-options'
import { windowsPtyForOwnerBackend } from '../../../shared/terminal/pty/native-process/xterm-conpty-options'
import { createWslGuestRootObserver } from '../../../shared/shell/wsl/wsl-guest-root-marker'
import { agentSuppressesOscColorQueryReplies } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { PtyStartupIngress } from '../../../shared/terminal/pty/ingress/pty-startup-ingress'

/** Couple barrier emissions and snapshot ownership so neither can lag the output plane. */
export function createSessionOutputPipeline(
  opts: SessionOptions,
  isAlive: () => boolean,
  canSuspend?: () => boolean
) {
  const { subprocess } = opts
  let barrier: TerminalShellRecoveryBarrier | null = null
  const output = new SessionOutputPlane({
    cols: opts.cols,
    rows: opts.rows,
    scrollback: opts.scrollback,
    wslDistro: opts.wslDistro,
    uncHost: opts.uncHost,
    historySeedChunks: opts.historySeedChunks,
    historySeedAfterContent: opts.historySeedAfterContent,
    windowsPty: windowsPtyForOwnerBackend(opts.ownerBackend, release()),
    getTerminalOwner: () => barrier?.getOwner(),
    canSuspend,
    ...(opts.handoverOutput ? { handoverState: opts.handoverOutput } : {})
  })
  const recoveryBarrier = new TerminalShellRecoveryBarrier({
    confirmShellForeground: async (context) => {
      if (!(await subprocess.confirmShellForeground?.(context))) {
        return false
      }
      // A silent job can take the PTY without updating the last frame's group.
      return (
        context !== 'idle' ||
        (await subprocess.readForegroundGroupAsync?.({ updateCache: false })) === subprocess.pid
      )
    },
    inheritedScreenAtShell:
      opts.handoverOutput?.recoverAlternateScreen === true &&
      opts.handoverOutput.checkpoint.visibleProjection?.modes?.alternateScreen === true &&
      subprocess.pid > 0
        ? () => subprocess.readForegroundGroup?.() === subprocess.pid
        : undefined,
    release: (emission) => output.emit(emission),
    isAlive,
    shellMarkHistoryUnknown: opts.shellMarkHistoryUnknown
  })
  barrier = recoveryBarrier
  const startupIngress = new PtyStartupIngress({
    ...(opts.startupIngress ? { intent: opts.startupIngress } : {}),
    suppressColorQueryReplies: agentSuppressesOscColorQueryReplies(opts.launchAgent),
    ...(opts.ownerBackend ? { ownerBackend: opts.ownerBackend } : {}),
    readForegroundGroup: subprocess.readForegroundGroup,
    write: (data) => subprocess.write(data),
    ...(subprocess.fencedWrite
      ? { fencedWrite: (fgPgid: number, data: string) => subprocess.fencedWrite?.(fgPgid, data) }
      : {}),
    onEmission: (emission) => recoveryBarrier.accept(emission)
  })
  return { output, recoveryBarrier, startupIngress }
}

export function createSessionShellReady(
  opts: SessionOptions,
  output: SessionOutputPlane,
  session: Pick<Session, 'startupIngress' | 'noteInputWritten' | 'startupInputQueued'>
): SessionShellReadyBarrier {
  const acceptStartupIngress = (data: string): void => session.startupIngress.accept(data)
  const observeRoot = opts.onWslGuestRoot && createWslGuestRootObserver(opts.onWslGuestRoot)
  const barrier = new SessionShellReadyBarrier({
    sessionId: opts.sessionId,
    subprocess: opts.subprocess,
    // Read responderParser only when startup DA1 interception is needed so it never pins idle emulators.
    responderParser: opts.shellReadySupported ? output.responderParser : undefined,
    shellReadySupported: opts.shellReadySupported,
    ...(opts.reportReadinessEvent ? { reportReadinessEvent: opts.reportReadinessEvent } : {}),
    shellReadyTimeoutMs: opts.shellReadyTimeoutMs,
    installDeviceAttributesFilter: () => output.installDeviceAttributesFilter(),
    releaseDeviceAttributesFilter: () => output.releaseDeviceAttributesFilter(),
    noteQueuedInputWritten: () => session.noteInputWritten(),
    acceptStartupIngress: observeRoot
      ? (data) => {
          observeRoot(data)
          acceptStartupIngress(data)
        }
      : acceptStartupIngress
  })
  session.startupInputQueued = () => barrier.hasQueuedInput
  return barrier
}
