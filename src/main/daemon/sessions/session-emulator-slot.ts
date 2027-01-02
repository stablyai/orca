import type { HeadlessEmulator } from '../emulation/headless-emulator'
import { KittyPlaceholderImages } from '../emulation/kitty-placeholder-images'
import type { SavedKittyImage } from '../emulation/kitty-image-screens'
import { noteEmulatorReleased } from '../emulation/quiet-output-memory-release'
import { fitsReply, replyRoom, type ReplySnapshotOptions } from '../emulation/reply-sized-snapshot'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import {
  computeSuspendTimerDelayMs,
  dequeuePacedSuspend,
  enqueuePacedSuspend
} from './idle-emulator-suspend-pacer'
import {
  EXITED_SESSION_IDLE_SUSPEND_MS,
  disposeEmulatorSafely,
  evaluateCanSuspend,
  normalizeIdleSuspendMs,
  projectResidentVisibleProjection,
  readSuspendedSnapshot,
  rehydrateOrFallbackEmulator,
  tryCaptureSuspendedCheckpoint,
  tryDecompressSuspendedVisibleProjection,
  type BaseVisibleProjectionSnapshot,
  type EmulatorRecreateOptions,
  type EmulatorSuspendDiagnostics,
  type SuspendedEmulatorCheckpoint
} from './suspended-emulator-checkpoint'

const MAX_DEFERRED_SUSPEND_RETRIES = 5

type EmulatorSlotState =
  | { kind: 'resident'; emulator: HeadlessEmulator }
  | { kind: 'suspended'; checkpoint: SuspendedEmulatorCheckpoint }
  | { kind: 'disposed' }

type SessionEmulatorSlotOptions = {
  emulator?: HeadlessEmulator
  initialCheckpoint?: SuspendedEmulatorCheckpoint
  initialImages?: readonly SavedKittyImage[] | undefined
  recreateOptions: EmulatorRecreateOptions
  canSuspend: () => boolean
  idleSuspendMs?: number | null | undefined
}

export class SessionEmulatorSlot {
  private state: EmulatorSlotState
  private images: KittyPlaceholderImages
  private readonly recreateOptions: EmulatorRecreateOptions
  private readonly canSuspend: () => boolean
  private currentDelayMs: number | null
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
    this.images =
      this.state.kind === 'suspended'
        ? KittyPlaceholderImages.suspended(opts.initialImages ?? [], this.state.checkpoint.rows)
        : KittyPlaceholderImages.of(opts.emulator!)
    this.recreateOptions = opts.recreateOptions
    this.canSuspend = opts.canSuspend
    this.currentDelayMs = normalizeIdleSuspendMs(opts.idleSuspendMs)
    this.armTimerIfNeeded()
  }

  exportCheckpoint(): SuspendedEmulatorCheckpoint | null {
    return this.state.kind === 'suspended'
      ? this.state.checkpoint
      : this.state.kind === 'resident'
        ? tryCaptureSuspendedCheckpoint(this.state.emulator)
        : null
  }

  saveImages = (paintedSeq?: number): SavedKittyImage[] => this.images.save(paintedSeq)
  markImages = (seq: number): void => this.images.markSnapshot(seq)

  private moveImagesTo(next: (saved: SavedKittyImage[]) => KittyPlaceholderImages): void {
    const saved = this.images.save()
    // First, so the bytes are not counted twice against the shared limit.
    this.images.dispose()
    this.images = next(saved)
  }

  get diagnostics(): EmulatorSuspendDiagnostics {
    const suspendedBytes =
      this.state.kind === 'suspended' ? this.state.checkpoint.compressedPayloadJson.byteLength : 0
    return { emulatorState: this.state.kind, suspendedBytes }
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

  noteSessionExited(): void {
    if (this.readOnlyDisposed || this.currentDelayMs === null) {
      return
    }
    this.deferredRetries = 0
    const nextDelay = Math.min(this.currentDelayMs, EXITED_SESSION_IDLE_SUSPEND_MS)
    if (nextDelay < this.currentDelayMs) {
      this.currentDelayMs = nextDelay
      if (this.state.kind === 'resident') {
        this.cancelTimer()
        this.armTimerIfNeeded()
      }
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
    this.moveImagesTo((saved) => KittyPlaceholderImages.suspended(saved, checkpoint.rows))
    this.state = { kind: 'suspended', checkpoint }
    this.deferredRetries = 0
    disposeEmulatorSafely(emulator)
    noteEmulatorReleased()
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

  private activateEmulator(): HeadlessEmulator | null {
    if (this.isInactive()) {
      return null
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return emulator
  }

  writeFireAndForget = (data: string): void => {
    this.activateEmulator()?.writeFireAndForget(data)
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
    return this.activateEmulator()?.isCursorOnEmptyPromptLine() ?? false
  }

  getCwd(): string | null {
    return this.state.kind === 'suspended'
      ? this.state.checkpoint.cwd
      : this.state.kind === 'resident'
        ? this.state.emulator.getCwd()
        : this.lastDisposedCwd
  }

  getPartialEscapeTailAnsi = (): string =>
    this.state.kind === 'suspended'
      ? this.state.checkpoint.partialEscapeTailAnsi
      : this.state.kind === 'resident'
        ? this.state.emulator.partialEscapeTailAnsi
        : ''

  /** Undefined when that is not known. */
  isAlternateScreen(): boolean | undefined {
    if (this.state.kind === 'suspended') {
      return this.state.checkpoint.visibleProjection.modes.alternateScreen
    }
    return this.state.kind === 'resident' && !this.state.emulator.hasWriteGap
      ? this.state.emulator.isAlternateScreen
      : undefined
  }

  getAppliedSize = (): { cols: number; rows: number } | null =>
    this.state.kind === 'suspended'
      ? { cols: this.state.checkpoint.cols, rows: this.state.checkpoint.rows }
      : this.state.kind === 'resident'
        ? this.state.emulator.getAppliedSize()
        : null

  flushParsedWrites = (): Promise<void> =>
    this.state.kind === 'resident' ? this.state.emulator.write('') : Promise.resolve()

  getSnapshot(opts: ReplySnapshotOptions = {}): TerminalSnapshot | null {
    if (this.state.kind === 'disposed') {
      return null
    }
    const cached =
      this.state.kind === 'suspended'
        ? readSuspendedSnapshot(this.state.checkpoint, opts.scrollbackRows)
        : null
    if (cached && fitsReply(cached, replyRoom(opts))) {
      return cached
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return emulator.hasWriteGap ? null : emulator.getReplySnapshot(opts)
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
    return emulator.hasWriteGap ? null : projectResidentVisibleProjection(emulator)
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
      noteEmulatorReleased()
    } else if (this.state.kind === 'suspended') {
      this.lastDisposedCwd = this.state.checkpoint.cwd
    }
    this.images.dispose()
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
    this.moveImagesTo((saved) => {
      const images = KittyPlaceholderImages.of(emulator)
      images.restore(saved)
      return images
    })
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
