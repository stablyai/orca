import type { PtyCellSize } from '#shared/terminal/pty/pty-cell-size'
import type { PosixIdlePtyGuard } from '../../pty/process-retirement/idle-pty-teardown-refusal'
import { createSessionInitialOutput } from './session-initial-output'
import { normalizeResizePtySize } from '../protocol/daemon-pty-size'
import type { SessionOutputPlane, AttachedClient } from './session-output-plane'
import { createSessionOutputPipeline, createSessionShellReady } from './session-output-pipeline'
import { SessionProducerPause, type StreamStallHandler } from './session-producer-pause'
import type { SessionShellReadyBarrier } from './session-shell-ready-barrier'
import type { TerminalShellRecoveryBarrier } from '../shell-readiness/terminal-shell-recovery-barrier'
import { SessionTerminationController } from './session-termination-controller'
import { SessionProcessInspection } from './session-process-inspection'
import type { HandoverSessionRecord } from './session-handover-state'
import {
  detachSessionResourcesForHandover,
  disposeSessionResources,
  exportSessionHandoverRecord,
  handleSessionSubprocessExit,
  type SessionTeardownContext
} from './session-exit-teardown'
import type { SessionOptions } from './session-options'
import { WslShellExitMarkerScanner } from './session-wsl-shell-exit-marker'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { randomUUID } from 'node:crypto'
import type { PtyStartupIngress } from '#shared/terminal/pty/ingress/pty-startup-ingress'

import type {
  SessionState,
  ShellReadyState,
  TakePendingOutputResult
} from '../protocol/daemon-rpc-contract'
import type { ReplySnapshotOptions } from '../emulation/reply-sized-snapshot'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'

export class Session extends SessionProcessInspection {
  readonly sessionId: string
  readonly incarnationId: string
  inputHistoryIncomplete: boolean
  readonly terminalHandle: string | null
  readonly launchAgent: TuiAgent | null
  readonly wslDistro: string | null
  readonly ownerBackend?: SessionOptions['ownerBackend']
  private _state: SessionState = 'running'
  private _exitCode: number | null = null
  exitCause: TerminalExitCause | undefined
  private readonly initialOutput: ReturnType<typeof createSessionInitialOutput>
  private _disposed = false
  private readonly onSessionExit?: (code: number) => void
  private readonly output: SessionOutputPlane
  private readonly producerPause: SessionProducerPause
  private readonly shellReady: SessionShellReadyBarrier
  private readonly termination: SessionTerminationController
  readonly startupIngress: PtyStartupIngress
  protected readonly recoveryBarrier: TerminalShellRecoveryBarrier
  private readonly wslShellExit: WslShellExitMarkerScanner | null

  constructor(opts: SessionOptions) {
    super(opts.subprocess, opts.handoverShellLifecycle)
    this.initialOutput = createSessionInitialOutput(opts)
    this.sessionId = opts.sessionId
    this.inputHistoryIncomplete = opts.incarnationId !== undefined
    this.incarnationId = opts.incarnationId ?? randomUUID()
    this.terminalHandle = opts.terminalHandle ?? null
    this.launchAgent = opts.launchAgent ?? null
    this.wslDistro = opts.wslDistro ?? null
    this.wslShellExit = this.wslDistro ? new WslShellExitMarkerScanner() : null
    this.ownerBackend = opts.ownerBackend
    this.onSessionExit = opts.onExit
    const isAlive = () => !this._disposed && this._state !== 'exited'
    const canSuspend = () =>
      this._state === 'exited' ||
      (this.shellReady !== undefined && this.shellReady.state !== 'pending')
    const pipeline = createSessionOutputPipeline(opts, isAlive, canSuspend)
    this.output = pipeline.output
    this.recoveryBarrier = pipeline.recoveryBarrier
    this.startupIngress = pipeline.startupIngress
    this.producerPause = new SessionProducerPause(this.subprocess)
    this.termination = new SessionTerminationController({
      sessionId: this.sessionId,
      subprocess: this.subprocess,
      isExited: () => this._state === 'exited',
      releaseProducerPause: (pauseOpts) => this.producerPause.release(pauseOpts)
    })

    let shellReady: SessionShellReadyBarrier | undefined
    try {
      shellReady = createSessionShellReady(opts, this.output, this)
      this.shellReady = shellReady
      this.subprocess.onData((data) => {
        this.noteOutput()
        // Only the startup command has been written. Under a login wrapper the shell names its own PID.
        const shellPid = this.shellIsRootChild ? this.shellReady.startupShellPid : this.pid
        if (this.launchAgent && this.inputWrites === 1 && shellPid) {
          this.launchNote.observeStartupOutput(
            this.subprocess.rustPtyMeta?.getForegroundProcessGroup(),
            shellPid
          )
        }
        this.wslShellExit?.observe(data)
        if (!this._disposed) {
          this.shellReady.ingestSubprocessData(this.shellLifecycle.accept(data))
        }
      })
      this.subprocess.onExit((code, cause) => this.handleSubprocessExit(code, cause))
    } catch (error) {
      this._disposed = true
      shellReady?.dispose()
      this.recoveryBarrier.dispose()
      this.output.disposeEmulator()
      throw error
    }
  }

  get state(): SessionState {
    return this._state
  }
  get shellState(): ShellReadyState {
    return this.shellReady.state
  }
  get historySeedShellPosition(): string | undefined {
    return this.output.historySeedShellPosition
  }
  get historySeeded(): boolean | undefined {
    return this.output.historySeeded
  }
  get exitCode(): number | null {
    return this._exitCode
  }
  get isAlive(): boolean {
    return this._state !== 'exited'
  }
  get hasAttachedClients(): boolean {
    return this.output.hasAttachedClients
  }
  get physicalCompletion(): Promise<void> {
    return this.termination.physicalCompletion
  }
  get isTerminating(): boolean {
    return this.termination.isTerminating
  }
  beginTermination = (): boolean => this.termination.beginTermination()
  get pid(): number {
    return this.subprocess.pid
  }

  write(data: string): void | false {
    // Human input must reach rc-file readers while automatic startup commands wait for readiness.
    if (this.isAlive && !this._disposed && !this.startupIngress.answerLiveQueryReply(data)) {
      if (this.launchAgent) {
        this.launchNote.beforeInput()
      }
      this.output.noteActivity()
      this.recoveryBarrier.forgetIdlePromptOnInput()
      this.focusReport.observeInput(data, this.recoveryBarrier.focusReportingArming)
      this.shellReady.observeTypedInput(data)
      this.producerPause.noteInput(data)
      return this.writeInput(data)
    }
  }

  /** No viewer is left to blur, so tell a ?1004 program focus is gone unless it already heard so. */
  reportFocusLost(): void {
    if (!this.isAlive || this._disposed) {
      return
    }
    const focusOut = this.focusReport.takeFocusLoss(this.recoveryBarrier.focusReportingArming)
    if (focusOut) {
      this.subprocess.write(focusOut)
    }
  }

  /** Orca's own startup command: held by the shell-ready barrier until the shell can read it. */
  writeStartupCommand(data: string): void {
    this.shellLifecycle.invalidateInput()
    if (this._state !== 'exited' && !this._disposed && !this.shellReady.tryEnqueue(data)) {
      this.writeInput(data)
    }
  }

  resize(cols: number, rows: number, cell?: PtyCellSize): void {
    const next = this.isAlive && !this._disposed && normalizeResizePtySize(cols, rows)
    if (!next) {
      return
    }
    this.repaintNudge.retire()
    this.output.resize(next.cols, next.rows)
    this.subprocess.resize(next.cols, next.rows, cell)
  }

  /** Apply PTY backpressure with separate lost-resume and stream-stall protection. */
  pauseProducer(source?: 'stream', onStall?: StreamStallHandler) {
    const exited = this._state === 'exited' || this._disposed
    const canPause = this.termination.streamPauseAnswer(this.hasAttachedClients)
    return exited ? 'exited' : this.producerPause.pause(source, canPause, onStall)
  }

  resumeProducer = (source?: 'stream'): void => this.producerPause.resumeClient(source)
  setHandoverPaused = (paused: boolean): void => this.producerPause.setHandoverPaused(paused)
  signalTerminationRoot = (): void => this.termination.signalTerminationRoot()
  scheduleForceDisposeFallback = (): void => this.termination.scheduleForceDisposeFallback()
  forceKillAndWaitForExit = (timeoutMs?: number, idleGuard?: PosixIdlePtyGuard): Promise<void> =>
    this.termination.forceKillAndWaitForExit(timeoutMs, idleGuard)
  cancelTermination = (): void => this.termination.cancelTermination()
  signal = (sig: string): void => this.termination.signal(sig)

  attachClient(client: Omit<AttachedClient, 'token'>): symbol {
    const firstViewer = !this.output.hasAttachedClients
    const token = this.output.attachClient(client)
    this.producerPause.noteViewerAttached(firstViewer)
    return token
  }

  detachClient(token: symbol): void {
    this.output.detachClient(token)
    // With no viewer left to resume the producer, release its pause eagerly.
    if (!this.output.hasAttachedClients) {
      this.producerPause.release({ resume: true, reason: 'released' })
      this.reportFocusLost()
    }
  }

  detachAllClients(): void {
    this.output.clearClients()
    this.producerPause.release({ resume: true, reason: 'released' })
  }

  getSnapshot(opts: ReplySnapshotOptions = {}): TerminalSnapshot | null {
    this.startupIngress.snapshotBarrier()
    return this.output.getSnapshot(opts)
  }
  getVisibleProjection() {
    this.startupIngress.snapshotBarrier()
    return this.output.getVisibleProjection()
  }
  getPartialEscapeTailAnsi = (): string => this.output.getPartialEscapeTailAnsi()
  getAppliedSize = (): { cols: number; rows: number } | null => this.output.getAppliedSize()
  takePendingOutput = (
    includeSnapshot: boolean,
    opts: { teardownSnapshot?: boolean; overflowTail?: boolean } = {}
  ): TakePendingOutputResult | null =>
    this._disposed
      ? null
      : this.output.takePendingOutput(
          includeSnapshot,
          includeSnapshot && opts.teardownSnapshot === true ? this.prepareForFinalSnapshot() : '',
          (besideBytes) => this.getSnapshot({ besideBytes }),
          opts.overflowTail
        )
  getCwd = (): string | null => this.output.getCwd()
  getEmulatorDiagnostics = () => this.output.getEmulatorDiagnostics()
  settleShellOwnershipConfirmation = async (): Promise<void> => {
    await this.recoveryBarrier.awaitProofSettled()
    await this.output.flushParsedWrites()
  }
  clearScrollback = (): void => {
    const sentCtrlL = this.output.clearScrollback(this.subprocess, this.shellReady.isGatingWrites)
    // A running program keeps diffing against the frame the clear erased; an idle prompt needs no redraw.
    if (!sentCtrlL && this.recoveryBarrier.commandActivity !== 'idle') {
      this.requestRepaint()
    }
  }
  resetInputModes = (): void =>
    this.output.applyInputModeGround(this.recoveryBarrier.groundInputModes())

  prepareForFinalSnapshot(): string {
    const held = this.shellReady.releaseHeldBytes()
    this.startupIngress.snapshotBarrier(true)
    // Flush last: the ingress snapshot barrier can emit more held bytes into recovery.
    this.recoveryBarrier.flushPending()
    return held
  }

  private teardownContext(): SessionTeardownContext {
    return {
      incarnationId: this.incarnationId,
      getState: () => this._state,
      setState: (s) => (this._state = s),
      setExitCode: (code) => (this._exitCode = code),
      setExitCause: (cause) => (this.exitCause = cause),
      isDisposed: () => this._disposed,
      drainStartupOutput: () => this.drainStartupOutput(),
      wslShellReportedStatus: () => this.wslShellExit?.reportedStatus,
      teardownSubprocess: () => this.#teardownSubprocess(),
      onSessionExit: this.onSessionExit,
      initialOutput: this.initialOutput,
      output: this.output,
      producerPause: this.producerPause,
      shellReady: this.shellReady,
      termination: this.termination,
      recoveryBarrier: this.recoveryBarrier
    }
  }

  dispose = (): void => disposeSessionResources(this.teardownContext())
  disposeSubprocess(): void {
    this.#teardownSubprocess()
    this._state = 'exited'
  }
  async forceKillAndDisposeSubprocess(): Promise<void> {
    await this.forceKillAndWaitForExit()
    this.dispose()
  }

  #teardownSubprocess(): void {
    if (this._disposed) {
      return
    }
    this._disposed = true
    this.output.markDisposed()
    this.producerPause.release({ resume: true, reason: 'exited' })
    this.termination.cancelForceKillFallback()
    this.shellReady.dispose()
    this.termination.disposeSubprocessHandle()
  }

  private drainStartupOutput(): void {
    this.focusReport.finishGain()
    this.shellReady.releaseDeviceAttributes()
    this.shellReady.releaseHeldBytes()
    this.startupIngress.drainAndClose()
    this.recoveryBarrier.flushPending()
  }

  private handleSubprocessExit(code: number, cause?: TerminalExitCause): void {
    handleSessionSubprocessExit(this.teardownContext(), code, cause)
  }

  exportHandoverRecord = (): Promise<HandoverSessionRecord | null> => {
    // A checkpoint omits unclassified bytes and queued launches. Leave them with the live owner.
    if (
      this.shellReady.hasQueuedInput ||
      this.shellReady.hasHeldOutput ||
      this.startupIngress.hasHeldOutput ||
      this.recoveryBarrier.hasHeldOutput
    ) {
      return Promise.resolve(null)
    }
    return exportSessionHandoverRecord(
      this,
      this.subprocess.rustPtyMeta,
      this._disposed,
      this.output
    )
  }

  detachForHandover = (): void => {
    this.focusReport.finishGain()
    if (this._disposed) {
      return
    }
    this._disposed = true
    detachSessionResourcesForHandover({
      markDisposed: () => {},
      ...this.teardownContext(),
      detachSubprocess: () => this.subprocess.detachWithoutKilling?.()
    })
  }

  closeStartupQueryAuthority = (): number => this.startupIngress.closeQueryAuthority()
}
