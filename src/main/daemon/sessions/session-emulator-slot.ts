import type { HeadlessEmulator } from '../emulation/headless-emulator'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import {
  computeEffectiveIdleSuspendDelayMs,
  computeSuspendTimerDelayMs,
  dequeuePacedSuspend,
  enqueuePacedSuspend
} from './idle-emulator-suspend-pacer'
import * as checkpoint from './suspended-emulator-checkpoint'

const MAX_DEFERRED_SUSPEND_RETRIES = 5

type EmulatorSlotState =
  | { kind: 'resident'; emulator: HeadlessEmulator }
  | { kind: 'suspended'; checkpoint: checkpoint.SuspendedEmulatorCheckpoint }
  | { kind: 'disposed' }

export type SessionEmulatorSlotOptions = {
  emulator?: HeadlessEmulator
  initialCheckpoint?: checkpoint.SuspendedEmulatorCheckpoint
  recreateOptions: checkpoint.EmulatorRecreateOptions
  canSuspend: () => boolean
  idleSuspendMs?: number | null | undefined
}

export class SessionEmulatorSlot {
  private state: EmulatorSlotState
  private readonly recreateOptions: checkpoint.EmulatorRecreateOptions
  private readonly canSuspend: () => boolean
  private baseDelayMs: number | null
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
    this.baseDelayMs = checkpoint.normalizeIdleSuspendMs(opts.idleSuspendMs)
    this.currentDelayMs = this.baseDelayMs
    this.armTimerIfNeeded()
  }

  exportCheckpoint(): checkpoint.SuspendedEmulatorCheckpoint | null {
    return this.state.kind === 'suspended'
      ? this.state.checkpoint
      : this.state.kind === 'resident'
        ? checkpoint.tryCaptureSuspendedCheckpoint(this.state.emulator)
        : null
  }

  get diagnostics(): checkpoint.EmulatorSuspendDiagnostics {
    const suspendedBytes =
      this.state.kind === 'suspended' ? this.state.checkpoint.compressedPayloadJson.byteLength : 0
    return { emulatorState: this.state.kind, suspendedBytes }
  }

  get responderParser(): HeadlessEmulator['responderParser'] {
    return this.ensureResident().responderParser
  }

  private isInactive = (): boolean => this.readOnlyDisposed || this.state.kind === 'disposed'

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
    if (!this.readOnlyDisposed && this.state.kind === 'resident') {
      this.deferredRetries = 0
      this.armTimerIfNeeded()
    }
  }

  private applyEffectiveDelay(): void {
    const next = computeEffectiveIdleSuspendDelayMs(
      this.baseDelayMs,
      this.exited,
      this.backgrounded,
      checkpoint.EXITED_SESSION_IDLE_SUSPEND_MS
    )
    if (next === this.currentDelayMs) {
      return
    }
    const shortened = next !== null && (this.currentDelayMs === null || next < this.currentDelayMs)
    this.currentDelayMs = next
    if (this.state.kind !== 'resident') {
      return
    }
    this.cancelTimer()
    if (shortened && next !== null) {
      const remaining = next - Math.max(0, Date.now() - this.lastActivityAt)
      return remaining <= 0 ? enqueuePacedSuspend(this) : this.armTimerIfNeeded(remaining)
    }
    this.armTimerIfNeeded()
  }

  setBackground(background: boolean): void {
    if (!this.readOnlyDisposed && this.backgrounded !== background) {
      this.backgrounded = background
      this.deferredRetries = 0
      this.applyEffectiveDelay()
    }
  }

  noteSessionExited(): void {
    if (!this.readOnlyDisposed && !this.exited) {
      this.exited = true
      this.deferredRetries = 0
      this.applyEffectiveDelay()
    }
  }

  suspendNow(): boolean {
    if (this.readOnlyDisposed || this.state.kind !== 'resident') {
      return false
    }
    const { emulator } = this.state
    const verdict = checkpoint.evaluateCanSuspend(this.canSuspend, emulator)
    if (verdict === 'disable') {
      this.baseDelayMs = null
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
    const captured = checkpoint.tryCaptureSuspendedCheckpoint(emulator)
    if (!captured) {
      this.baseDelayMs = null
      this.currentDelayMs = null
      return false
    }
    this.state = { kind: 'suspended', checkpoint: captured }
    this.deferredRetries = 0
    checkpoint.disposeEmulatorSafely(emulator)
    return true
  }

  private remainingIdleMs = (): number =>
    !this.activitySinceArm || this.currentDelayMs === null
      ? 0
      : this.currentDelayMs - Math.max(0, Date.now() - this.lastActivityAt)

  runPacedSuspend = (): void => this.handleIdleExpiry(false)

  private withActiveEmulator<T>(fallback: T, fn: (emulator: HeadlessEmulator) => T): T {
    if (this.isInactive()) {
      return fallback
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return fn(emulator)
  }

  write = (data: string): Promise<void> =>
    this.withActiveEmulator(Promise.resolve(), (emulator) => emulator.write(data))

  resize(cols: number, rows: number): void {
    if (
      this.state.kind === 'suspended' &&
      this.state.checkpoint.cols === cols &&
      this.state.checkpoint.rows === rows
    ) {
      return
    }
    this.withActiveEmulator(undefined, (emulator) => emulator.resize(cols, rows))
  }

  clearScrollback = (): void =>
    this.withActiveEmulator(undefined, (emulator) => emulator.clearScrollback())

  isCursorOnEmptyPromptLine = (): boolean =>
    this.withActiveEmulator(false, (emulator) => emulator.isCursorOnEmptyPromptLine())

  getCwd = (): string | null =>
    this.state.kind === 'suspended'
      ? this.state.checkpoint.cwd
      : this.state.kind === 'resident'
        ? this.state.emulator.getCwd()
        : this.lastDisposedCwd

  getPartialEscapeTailAnsi = (): string =>
    this.state.kind === 'suspended'
      ? this.state.checkpoint.partialEscapeTailAnsi
      : this.state.kind === 'resident'
        ? this.state.emulator.partialEscapeTailAnsi
        : ''

  getAppliedSize = (): { cols: number; rows: number } | null =>
    this.state.kind === 'suspended'
      ? { cols: this.state.checkpoint.cols, rows: this.state.checkpoint.rows }
      : this.state.kind === 'resident'
        ? this.state.emulator.getAppliedSize()
        : null

  flushParsedWrites = (): Promise<void> =>
    this.state.kind === 'resident' ? this.state.emulator.write('') : Promise.resolve()

  getSnapshot(opts: { scrollbackRows?: number } = {}): TerminalSnapshot | null {
    if (this.state.kind === 'disposed') {
      return null
    }
    const cached =
      this.state.kind === 'suspended'
        ? checkpoint.readSuspendedSnapshot(this.state.checkpoint, opts.scrollbackRows)
        : null
    if (cached) {
      return cached
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return emulator.getSnapshot(opts)
  }

  getVisibleProjection(): checkpoint.BaseVisibleProjectionSnapshot | null {
    if (this.state.kind === 'disposed') {
      return null
    }
    const cached =
      this.state.kind === 'suspended'
        ? checkpoint.tryDecompressSuspendedVisibleProjection(this.state.checkpoint)
        : null
    if (cached) {
      return cached
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return checkpoint.projectResidentVisibleProjection(emulator)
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
    const { emulator, recoveredFromFailure } = checkpoint.rehydrateOrFallbackEmulator(
      this.state.checkpoint,
      this.recreateOptions
    )
    if (recoveredFromFailure) {
      this.baseDelayMs = null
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
