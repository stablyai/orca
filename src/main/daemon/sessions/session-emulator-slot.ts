import type { HeadlessEmulator } from '../emulation/headless-emulator'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import {
  computeSuspendTimerDelayMs,
  dequeuePacedSuspend,
  enqueuePacedSuspend
} from './idle-emulator-suspend-pacer'
import {
  disposeEmulatorSafely,
  evaluateCanSuspend,
  normalizeIdleSuspendMs,
  projectResidentVisibleProjection,
  readSuspendedSnapshot,
  rehydrateOrFallbackEmulator,
  resolveIdleSuspendDelayMs,
  tryCaptureSuspendedCheckpoint,
  tryDecompressSuspendedVisibleProjection,
  type BaseVisibleProjectionSnapshot,
  type EmulatorRecreateOptions,
  type EmulatorSuspendDiagnostics,
  type SuspendedEmulatorCheckpoint
} from './suspended-emulator-checkpoint'

import {
  exportSlotCheckpoint,
  readSlotAppliedSize,
  readSlotCwd,
  readSlotDiagnostics,
  readSlotPartialEscapeTailAnsi,
  type EmulatorSlotState
} from './session-emulator-slot-readers'

const MAX_DEFERRED_SUSPEND_RETRIES = 5

export type SessionEmulatorSlotOptions = {
  emulator?: HeadlessEmulator
  initialCheckpoint?: SuspendedEmulatorCheckpoint
  recreateOptions: EmulatorRecreateOptions
  canSuspend: () => boolean
  idleSuspendMs?: number | null | undefined
}

export class SessionEmulatorSlot {
  private state: EmulatorSlotState
  private readonly recreateOptions: EmulatorRecreateOptions
  private readonly canSuspend: () => boolean
  private readonly foregroundDelayMs: number | null
  private currentDelayMs: number | null
  private backgrounded = false
  private exited = false
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private lastActivityAt = Date.now()
  private activitySinceArm = false
  private deferredRetries = 0
  private readOnlyDisposed = false
  private lastDisposedCwd: string | null = null

  constructor(opts: SessionEmulatorSlotOptions) {
    this.state = opts.initialCheckpoint
      ? { kind: 'suspended', checkpoint: opts.initialCheckpoint }
      : { kind: 'resident', emulator: opts.emulator! }
    this.recreateOptions = opts.recreateOptions
    this.canSuspend = opts.canSuspend
    this.foregroundDelayMs = normalizeIdleSuspendMs(opts.idleSuspendMs)
    this.currentDelayMs = this.foregroundDelayMs
    this.armTimerIfNeeded()
  }

  exportCheckpoint = (): SuspendedEmulatorCheckpoint | null => exportSlotCheckpoint(this.state)

  get diagnostics(): EmulatorSuspendDiagnostics {
    return readSlotDiagnostics(this.state)
  }

  get responderParser(): HeadlessEmulator['responderParser'] {
    return this.ensureResident().responderParser
  }

  private isInactive(): boolean {
    return this.readOnlyDisposed || this.state.kind === 'disposed'
  }

  noteActivity(): void {
    if (this.isInactive()) {
      return
    }
    dequeuePacedSuspend(this)
    this.lastActivityAt = Date.now()
    this.activitySinceArm = true
    this.deferredRetries = 0
    if (this.state.kind === 'resident') {
      this.armTimerIfNeeded()
    }
  }

  notePreconditionChanged(): void {
    if (this.readOnlyDisposed || this.state.kind !== 'resident') {
      return
    }
    this.deferredRetries = 0
    this.armTimerIfNeeded()
  }

  setBackgrounded(background: boolean): void {
    if (!this.readOnlyDisposed && this.backgrounded !== background) {
      this.backgrounded = background
      this.updateDelayMs()
    }
  }

  noteSessionExited(): void {
    if (!this.readOnlyDisposed && !this.exited) {
      this.exited = true
      this.updateDelayMs()
    }
  }

  private updateDelayMs(): void {
    const nextDelay = resolveIdleSuspendDelayMs(this.foregroundDelayMs, this.currentDelayMs, {
      exited: this.exited,
      backgrounded: this.backgrounded
    })
    if (nextDelay === this.currentDelayMs) {
      return
    }
    this.deferredRetries = 0
    this.currentDelayMs = nextDelay
    if (this.state.kind === 'resident') {
      this.cancelTimer()
      this.armTimerIfNeeded()
    }
  }

  suspendNow(): boolean {
    if (this.readOnlyDisposed || this.state.kind !== 'resident') {
      return false
    }
    const { emulator } = this.state
    const verdict = evaluateCanSuspend(this.canSuspend, emulator)
    if (verdict === 'disable') {
      this.currentDelayMs = null
      this.cancelTimer()
      return false
    }
    if (verdict === 'defer') {
      if (this.deferredRetries < MAX_DEFERRED_SUSPEND_RETRIES) {
        this.deferredRetries += 1
        this.armTimerIfNeeded()
      }
      return false
    }
    this.cancelTimer()
    const checkpoint = tryCaptureSuspendedCheckpoint(emulator)
    if (!checkpoint) {
      this.currentDelayMs = null
      return false
    }
    this.state = { kind: 'suspended', checkpoint }
    this.deferredRetries = 0
    disposeEmulatorSafely(emulator)
    return true
  }

  private remainingIdleMs(): number {
    if (!this.activitySinceArm || this.currentDelayMs === null) {
      return 0
    }
    return this.currentDelayMs - Math.max(0, Date.now() - this.lastActivityAt)
  }

  runPacedSuspend(): void {
    this.handleIdleExpiry(false)
  }

  write(data: string): Promise<void> {
    if (this.isInactive()) {
      return Promise.resolve()
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return emulator.write(data)
  }

  resize(cols: number, rows: number): void {
    if (
      this.isInactive() ||
      (this.state.kind === 'suspended' &&
        this.state.checkpoint.cols === cols &&
        this.state.checkpoint.rows === rows)
    ) {
      return
    }
    this.ensureResident().resize(cols, rows)
    this.noteActivity()
  }

  clearScrollback(): void {
    if (this.isInactive()) {
      return
    }
    this.ensureResident().clearScrollback()
    this.noteActivity()
  }

  isCursorOnEmptyPromptLine(): boolean {
    if (this.isInactive()) {
      return false
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return emulator.isCursorOnEmptyPromptLine()
  }

  getCwd = (): string | null => readSlotCwd(this.state, this.lastDisposedCwd)
  getPartialEscapeTailAnsi = (): string => readSlotPartialEscapeTailAnsi(this.state)
  getAppliedSize = (): { cols: number; rows: number } | null => readSlotAppliedSize(this.state)

  flushParsedWrites = (): Promise<void> =>
    this.state.kind === 'resident' ? this.state.emulator.write('') : Promise.resolve()

  getSnapshot(opts: { scrollbackRows?: number } = {}): TerminalSnapshot | null {
    if (this.state.kind === 'disposed') {
      return null
    }
    const cached =
      this.state.kind === 'suspended'
        ? readSuspendedSnapshot(this.state.checkpoint, opts.scrollbackRows)
        : null
    if (cached) {
      return cached
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return emulator.getSnapshot(opts)
  }

  getVisibleProjection(): BaseVisibleProjectionSnapshot | null {
    if (this.state.kind === 'disposed') {
      return null
    }
    const cached =
      this.state.kind === 'suspended'
        ? tryDecompressSuspendedVisibleProjection(this.state.checkpoint)
        : null
    if (cached) {
      return cached
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return projectResidentVisibleProjection(emulator)
  }

  markDisposed(): void {
    this.readOnlyDisposed = true
    this.cancelTimer()
  }

  cancelTimer(): void {
    dequeuePacedSuspend(this)
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  dispose(): void {
    this.markDisposed()
    if (this.state.kind === 'resident') {
      this.lastDisposedCwd = this.state.emulator.getCwd()
      this.state.emulator.dispose()
    } else if (this.state.kind === 'suspended') {
      this.lastDisposedCwd = this.state.checkpoint.cwd
    }
    this.state = { kind: 'disposed' }
  }

  private ensureResident(): HeadlessEmulator {
    if (this.state.kind === 'resident') {
      return this.state.emulator
    }
    if (this.state.kind === 'disposed') {
      throw new Error('Emulator has been disposed')
    }
    const { emulator, recoveredFromFailure } = rehydrateOrFallbackEmulator(
      this.state.checkpoint,
      this.recreateOptions
    )
    if (recoveredFromFailure) {
      this.currentDelayMs = null
    }
    this.state = { kind: 'resident', emulator }
    this.lastActivityAt = Date.now()
    this.activitySinceArm = false
    this.armTimerIfNeeded()
    return emulator
  }

  private canRunIdleTimer = (): boolean =>
    !this.readOnlyDisposed &&
    this.idleTimer === null &&
    this.currentDelayMs !== null &&
    this.state.kind === 'resident'

  private armTimerIfNeeded(delayOverrideMs?: number): void {
    if (!this.canRunIdleTimer() || this.currentDelayMs === null) {
      return
    }
    const delayMs = computeSuspendTimerDelayMs(this.currentDelayMs, delayOverrideMs)
    this.activitySinceArm = false
    const timer = setTimeout(() => {
      this.idleTimer = null
      this.handleIdleExpiry(true)
    }, delayMs)
    timer.unref?.()
    this.idleTimer = timer
  }

  private handleIdleExpiry(usePacer: boolean): void {
    if (!this.canRunIdleTimer()) {
      return
    }
    const remaining = this.remainingIdleMs()
    if (remaining > 0) {
      this.armTimerIfNeeded(remaining)
    } else {
      return usePacer ? enqueuePacedSuspend(this) : void this.suspendNow()
    }
  }
}
