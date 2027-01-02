import {
  prepareShellLifecycleStateLease,
  validateShellLifecycleStateLease
} from '../../managed-shell-lifecycle-state-file'
import type { ManagedShellLifecycleHandoverState } from '../../managed-shell-lifecycle'
import { ManagedShellLifecycle } from '../../managed-shell-lifecycle'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import type {
  ChildProcessVerdictRead,
  ForegroundAgentIdentity,
  SubprocessHandle
} from './session-subprocess-handle'
import type { TerminalForegroundSample } from '../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import { SessionFocusReport } from './session-focus-report'
import { SessionLaunchNote } from './session-launch-note'
import { SessionRepaintNudge } from './session-repaint-nudge'
import type { TerminalShellRecoveryBarrier } from '../shell-readiness/terminal-shell-recovery-barrier'
import type { JobTerminationOutcome } from '../../windows/windows-pty-job'
import { assertSessionInputOpen } from './session-input-path'
import { isGitForWindowsBashLauncherPathAsync } from '../../pty/shell-startup/git-bash'

export abstract class SessionProcessInspection {
  readonly shellLifecycle: ManagedShellLifecycle
  abstract readonly sessionId: string
  /** Main's launch note for this process; Session feeds it the output that can retire it. */
  readonly launchNote = new SessionLaunchNote()

  readonly processNameIsSpawnFile: boolean
  readonly shellIsRootChild: boolean

  protected readonly focusReport = new SessionFocusReport()
  protected readonly repaintNudge = new SessionRepaintNudge()
  protected abstract readonly recoveryBarrier: TerminalShellRecoveryBarrier
  /** PTY output chunks seen, so idle-shell proofs can tell whether the pane printed since. */
  protected _outputChunks = 0
  /** Input writes accepted, so a proof taken before a keystroke cannot vouch for what it started. */
  protected _inputWrites = 0
  private lastInputAt = 0
  /** Wall-clock time of the latest output or input, so a capture older than it cannot vouch for the pane. */
  protected _lastActivityAt = 0

  abstract get isAlive(): boolean
  abstract getAppliedSize(): { cols: number; rows: number } | null

  private lifecycleHandoverLease?: ReturnType<typeof prepareShellLifecycleStateLease>

  invalidateShellLifecycleOutputGap(ptyId: number): void {
    if (this.subprocess.rustPtyMeta?.ptyId === ptyId) {
      this.shellLifecycle.invalidateOutputGap()
    }
  }

  async prepareShellLifecycleHandoverLease() {
    if (!this.subprocess.shellLifecycleBinding) {
      return undefined
    }
    this.lifecycleHandoverLease ??= prepareShellLifecycleStateLease(
      this.subprocess.shellLifecycleStatePath
    )
    const receipt = this.lifecycleHandoverLease?.receipt
    // A temp cleaner can retire the producer file without retiring its live PTY.
    return receipt ? validateShellLifecycleStateLease(receipt).catch(() => undefined) : undefined
  }

  async abortShellLifecycleHandover(): Promise<void> {
    await this.lifecycleHandoverLease?.abort()
    this.lifecycleHandoverLease = undefined
  }

  commitShellLifecycleHandover(): void {
    this.lifecycleHandoverLease?.commit()
    this.lifecycleHandoverLease = undefined
  }

  constructor(
    protected readonly subprocess: SubprocessHandle,
    handover?: ManagedShellLifecycleHandoverState
  ) {
    this.shellLifecycle = new ManagedShellLifecycle(
      subprocess.shellLifecycleBinding,
      subprocess.shellLifecycleStatePath,
      handover
    )
    this.processNameIsSpawnFile = subprocess.processNameIsSpawnFile === true
    this.shellIsRootChild = subprocess.shellIsRootChild === true
  }

  get hasRustPtyBacking(): boolean {
    return this.subprocess.rustPtyMeta !== undefined
  }

  /** A Rust PTY whose shell runs in a job, so job membership can show its agent exiting. */
  get hasRustPtyJob(): boolean {
    return this.subprocess.rustPtyMeta?.hasJob === true
  }

  /** A PTY job result of unavailable does not prove child exit. */
  terminateOwnedTree(): JobTerminationOutcome | Promise<JobTerminationOutcome> {
    return this.subprocess.terminateOwnedTree()
  }

  /** Redraws the program without input by moving only the PTY, never the grid attaches read. */
  requestRepaint(): void {
    // WinPTY redraws its own scraped screen on a resize, so its bytes would not be the program's paint.
    if (this.isAlive && this.subprocess.resizeRedrawsOwnScreen !== true) {
      this.repaintNudge.request(
        () => this.getAppliedSize(),
        (cols, rows) => this.subprocess.resize(cols, rows),
        () => this.isAlive
      )
    }
  }

  inspectChildProcesses(
    fresh?: boolean,
    ignoreDetached?: boolean,
    jobMembershipOnly?: boolean,
    afterMs?: number,
    signal?: AbortSignal
  ): ChildProcessVerdictRead {
    return (
      this.subprocess.inspectChildProcesses?.(
        fresh,
        ignoreDetached,
        jobMembershipOnly,
        afterMs,
        signal
      ) ?? 'unverifiable'
    )
  }

  get outputChunks(): number {
    return this._outputChunks
  }

  get shellPath(): string | undefined {
    return this.subprocess.shellPath
  }

  /** The barrier restores 'shell' only after it proves a full-screen or mode-armed exit; a plain command leaves it revoked, so ask the host. */
  async confirmShellForeground(): Promise<boolean> {
    return (
      (await this.recoveryBarrier.confirmOwnerSettled()) ||
      ((await this.subprocess.confirmShellForeground?.('idle')) ?? false)
    )
  }

  /** Only a shell that never sent an OSC 133 mark: any other may be running a mouse program inside its own process. */
  async confirmMouseTrackingStale(): Promise<boolean> {
    const { shellPath } = this
    return (
      !!shellPath &&
      !this.recoveryBarrier.shellMarksSeen &&
      // Git Bash sends no marks, and its idle proof cannot exclude a running bash script.
      !(await isGitForWindowsBashLauncherPathAsync(shellPath)) &&
      ((await this.subprocess.confirmShellForeground?.('idle')) ?? false) &&
      !this.recoveryBarrier.shellMarksSeen
    )
  }

  getCommandActivity(
    afterMs: number
  ): TerminalShellRecoveryBarrier['commandActivity'] | 'input_since_capture' {
    const phase = this.recoveryBarrier.commandActivity
    return phase !== 'running' && (this.lastInputAt >= afterMs || this.startupInputQueued())
      ? 'input_since_capture'
      : phase
  }

  get inputWrites(): number {
    return this._inputWrites
  }

  get lastActivityAt(): number {
    return this._lastActivityAt
  }

  async prepareInput(): Promise<void> {
    assertSessionInputOpen(this)
    await this.focusReport.prepareInput(this.recoveryBarrier.focusReportingArming, (data) => {
      this.subprocess.write(data)
      assertSessionInputOpen(this)
    })
    assertSessionInputOpen(this)
  }

  protected noteOutput(): void {
    this.focusReport.finishGain()
    this._outputChunks += 1
    this._lastActivityAt = Date.now()
  }

  protected writeInput(data: string): void | false {
    this.noteInputWritten()
    return this.subprocess.write(data)
  }

  /** Set by the shell-ready barrier: a held startup command counts as pending input. */
  startupInputQueued: () => boolean = () => false

  /** Every PTY write, queued startup commands included, ends the recorded idle prompt. */
  noteInputWritten(): void {
    this.shellLifecycle.invalidateInput()
    this.recoveryBarrier.forgetIdlePromptOnInput()
    this._inputWrites += 1
    this.lastInputAt = this._lastActivityAt = Date.now()
  }

  /** True when the PTY backend exposes a live kernel foreground-group read (sync or async). */
  get hasLiveForegroundGroupReader(): boolean {
    return (
      this.subprocess.readForegroundGroup !== undefined ||
      this.subprocess.readForegroundGroupAsync !== undefined
    )
  }

  /** The PTY's foreground process group (tcgetpgrp); undefined where the master cannot say. */
  readForegroundGroup(): number | null | undefined {
    return this.subprocess.readForegroundGroup?.()
  }

  /** Live foreground process group (tcgetpgrp), preferring async bridge query for Rust-backed PTYs. */
  readForegroundGroupAsync(): Promise<number | null | undefined> {
    if (this.subprocess.readForegroundGroupAsync) {
      return this.subprocess.readForegroundGroupAsync()
    }
    return Promise.resolve(this.subprocess.readForegroundGroup?.())
  }

  observeForeground(): Promise<TerminalForegroundSample> {
    return (
      this.subprocess.observeForeground?.() ??
      Promise.resolve({ verdict: 'unverifiable', reason: 'source_unavailable' })
    )
  }

  getForegroundProcess(options?: { rawFallback?: boolean; cachedOnly?: boolean }): string | null {
    return this.subprocess.getForegroundProcess(options)
  }

  async settleForegroundRefresh(timeoutMs: number): Promise<void> {
    const pending = this.pendingForegroundRefresh()
    if (pending) {
      await withTimeout(pending, timeoutMs, undefined)
    }
  }

  pendingForegroundRefresh(): Promise<unknown> | null {
    return this.subprocess.pendingForegroundRefresh?.() ?? null
  }

  foregroundAgent(): ForegroundAgentIdentity | null {
    return this.subprocess.foregroundAgent?.() ?? null
  }

  async confirmForegroundProcess(context?: {
    decision?: boolean
    onCommandLines?: (lines: readonly string[] | undefined) => void
  }): Promise<string | null> {
    return (
      this.subprocess.confirmForegroundProcess?.(context) ?? this.subprocess.getForegroundProcess()
    )
  }
}
