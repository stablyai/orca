import type { SessionProcessInspection } from './session-process-inspection'
import { openCodeTerminalProfile } from '../../pty/opencode-terminal-profile'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { PtyOwnerBackend } from '../../../shared/terminal/pty/lifecycle/pty-owner-backend'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { buildHandoverSessionRecord, type HandoverSessionRecord } from './session-handover-state'
import type { RustPtySubprocessMeta } from './session-subprocess-handle'
import type { SessionOutputPlane } from './session-output-plane'
import type { SessionProducerPause } from './session-producer-pause'
import type { SessionShellReadyBarrier } from './session-shell-ready-barrier'
import type { SessionTerminationController } from './session-termination-controller'
import type { TerminalShellRecoveryBarrier } from '../shell-readiness/terminal-shell-recovery-barrier'
import type { createSessionInitialOutput } from './session-initial-output'
import type { DaemonLaunchNote } from '../protocol/daemon-launch-note-protocol'
import type { SessionState } from '../protocol/daemon-rpc-contract'
import { withWslShellReportedExit } from './session-wsl-shell-exit-marker'

export type SessionTeardownContext = {
  incarnationId: string
  getState: () => SessionState
  setState: (state: SessionState) => void
  setExitCode: (code: number) => void
  setExitCause: (cause: TerminalExitCause | undefined) => void
  isDisposed: () => boolean
  drainStartupOutput: () => void
  /** A WSL bridge pane: the status its guest shell's exit marker reported, if any. */
  wslShellReportedStatus: () => number | undefined
  teardownSubprocess: () => void
  onSessionExit?: (code: number) => void
  initialOutput: ReturnType<typeof createSessionInitialOutput>
  output: SessionOutputPlane
  producerPause: SessionProducerPause
  shellReady: SessionShellReadyBarrier
  termination: SessionTerminationController
  recoveryBarrier: TerminalShellRecoveryBarrier
}

export function disposeSessionResources(ctx: SessionTeardownContext): void {
  if (ctx.isDisposed()) {
    return
  }
  ctx.drainStartupOutput()
  const wasTerminating = ctx.termination.isTerminating && ctx.getState() !== 'exited'
  const clientsToNotify = wasTerminating ? ctx.output.snapshotClients() : []
  if (wasTerminating) {
    ctx.termination.forceKillDuringDispose().catch(() => {})
    ctx.setExitCode(-1)
    ctx.termination.clearTerminating()
  }
  ctx.teardownSubprocess()
  ctx.setState('exited')
  ctx.output.clearClients()
  ctx.shellReady.clearPendingWrites()
  ctx.recoveryBarrier.dispose()
  ctx.output.disposeEmulator()
  for (const client of clientsToNotify) {
    client.onExit(-1, ctx.incarnationId)
  }
}

export function handleSessionSubprocessExit(
  ctx: SessionTeardownContext,
  code: number,
  cause?: TerminalExitCause
): void {
  if (ctx.termination.isTerminating) {
    cause = { kind: 'operator_close' }
  }
  ctx.termination.markPhysicalExit()
  if (ctx.isDisposed()) {
    return
  }
  ctx.drainStartupOutput()
  cause = withWslShellReportedExit(
    ctx.initialOutput.resolveExit(code, cause, ctx.incarnationId),
    code,
    ctx.wslShellReportedStatus()
  )
  ctx.setExitCause(cause)
  ctx.setExitCode(code)
  ctx.setState('exited')
  ctx.termination.clearTerminating()
  ctx.producerPause.release({ resume: false, reason: 'exited' })
  ctx.termination.cancelForceKillFallback()
  ctx.shellReady.clearReadyTimer()
  ctx.shellReady.clearFlushGate()
  ctx.termination.disposeSubprocessHandle()
  ctx.output.broadcastExit(code, ctx.incarnationId, cause)
  ctx.onSessionExit?.(code)
  if (!ctx.isDisposed()) {
    ctx.output.noteSessionExited()
  }
}

export async function exportSessionHandoverRecord(
  session: {
    readonly isAlive: boolean
    readonly isTerminating: boolean
    readonly shellState: string
    readonly sessionId: string
    readonly incarnationId: string
    readonly terminalHandle: string | null
    readonly launchAgent: TuiAgent | null
    readonly launchNote: { forHandover: DaemonLaunchNote | null }
    readonly wslDistro: string | null
    readonly ownerBackend?: PtyOwnerBackend
  } & Pick<SessionProcessInspection, 'prepareShellLifecycleHandoverLease' | 'shellLifecycle'>,
  meta: RustPtySubprocessMeta | undefined,
  isDisposed: boolean,
  outputPlane: SessionOutputPlane
): Promise<HandoverSessionRecord | null> {
  if (
    !meta ||
    !session.isAlive ||
    isDisposed ||
    session.isTerminating ||
    session.shellState === 'pending'
  ) {
    return null
  }
  // Finish disk I/O before capturing the output and its private frame filter together.
  const lease = await session.prepareShellLifecycleHandoverLease()
  await outputPlane.flushParsedWrites()
  const output = outputPlane.exportHandoverState()
  if (!output) {
    return null
  }
  const record = buildHandoverSessionRecord({
    sessionId: session.sessionId,
    incarnationId: session.incarnationId,
    terminalHandle: session.terminalHandle,
    ...openCodeTerminalProfile(session),
    launchAgent: session.launchAgent,
    launchNote: session.launchNote.forHandover,
    wslDistro: session.wslDistro,
    ownerBackend: session.ownerBackend,
    appliedSize: outputPlane.getAppliedSize(),
    output,
    meta
  })
  const filter = session.shellLifecycle.exportHandoverState()
  return filter ? { ...record, shellLifecycle: { filter, ...(lease ? { lease } : {}) } } : record
}

export function detachSessionResourcesForHandover(ctx: {
  markDisposed: () => void
  output: SessionOutputPlane
  producerPause: SessionProducerPause
  termination: SessionTerminationController
  shellReady: SessionShellReadyBarrier
  detachSubprocess: () => void
  recoveryBarrier: TerminalShellRecoveryBarrier
}): void {
  ctx.markDisposed()
  ctx.output.markDisposed()
  ctx.producerPause.release({ resume: false, reason: 'exited' })
  ctx.termination.cancelForceKillFallback()
  ctx.shellReady.dispose()
  ctx.detachSubprocess()
  ctx.output.clearClients()
  ctx.recoveryBarrier.dispose()
  ctx.output.disposeEmulator()
}
