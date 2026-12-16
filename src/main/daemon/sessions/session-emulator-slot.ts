import type { HeadlessEmulator } from '../emulation/headless-emulator'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import { IdleEmulatorSuspend } from './idle-emulator-suspend'
import {
  disposeEmulatorSafely,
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

function measureSuspendedCheckpointBytes(checkpoint: SuspendedEmulatorCheckpoint): number {
  let bytes = checkpoint.compressedPayloadJson.byteLength
  for (const block of Object.values(checkpoint.trimmedSnapshotBlocks ?? {})) {
    bytes += block.compressedJson.byteLength
  }
  return bytes + (checkpoint.preview?.compressedTailRows?.byteLength ?? 0)
}

type EmulatorSlotState =
  | { kind: 'resident'; emulator: HeadlessEmulator }
  | { kind: 'suspended'; checkpoint: SuspendedEmulatorCheckpoint }
  | { kind: 'disposed' }

export type SessionEmulatorSlotOptions = {
  emulator?: HeadlessEmulator
  initialCheckpoint?: SuspendedEmulatorCheckpoint
  recreateOptions: EmulatorRecreateOptions
  canSuspend: () => boolean
  idleSuspendMs?: number | null | undefined
  incrementalSuspend?: { getGeneration: () => number }
}

export class SessionEmulatorSlot {
  private state: EmulatorSlotState
  private readonly recreateOptions: EmulatorRecreateOptions
  private readonly idleSuspend: IdleEmulatorSuspend
  private readOnlyDisposed = false
  private lastDisposedCwd: string | null = null

  constructor(opts: SessionEmulatorSlotOptions) {
    this.state = opts.initialCheckpoint
      ? { kind: 'suspended', checkpoint: opts.initialCheckpoint }
      : { kind: 'resident', emulator: opts.emulator! }
    this.recreateOptions = opts.recreateOptions
    this.idleSuspend = new IdleEmulatorSuspend({
      delayMs: opts.idleSuspendMs,
      getGeneration: opts.incrementalSuspend?.getGeneration,
      canSuspend: opts.canSuspend,
      getResident: () => (this.readOnlyDisposed ? null : this.peekResident()),
      commit: (emulator, checkpoint) => {
        this.state = { kind: 'suspended', checkpoint }
        disposeEmulatorSafely(emulator)
      }
    })
    this.idleSuspend.arm()
  }

  exportCheckpoint(): SuspendedEmulatorCheckpoint | null {
    return this.state.kind === 'suspended'
      ? this.state.checkpoint
      : this.state.kind === 'resident'
        ? tryCaptureSuspendedCheckpoint(this.state.emulator)
        : null
  }

  get diagnostics(): EmulatorSuspendDiagnostics {
    const suspendedBytes =
      this.state.kind === 'suspended' ? measureSuspendedCheckpointBytes(this.state.checkpoint) : 0
    return { emulatorState: this.state.kind, suspendedBytes }
  }

  get responderParser(): HeadlessEmulator['responderParser'] {
    return this.ensureResident().responderParser
  }

  /** Returns the resident emulator without waking a suspended checkpoint. */
  peekResident = (): HeadlessEmulator | null =>
    this.state.kind === 'resident' ? this.state.emulator : null

  /** Returns the suspended checkpoint without waking the emulator. */
  peekSuspendedCheckpoint = (): SuspendedEmulatorCheckpoint | null =>
    this.state.kind === 'suspended' ? this.state.checkpoint : null

  /** Reads alternate-screen mode without waking a suspended checkpoint. */
  peekAlternateScreen = (): boolean | null =>
    this.state.kind === 'suspended'
      ? this.state.checkpoint.visibleProjection.modes.alternateScreen
      : this.state.kind === 'resident'
        ? this.state.emulator.isAlternateScreen
        : null

  /** Rehydrates if suspended without recording activity (for passive reads); returns null when disposed. */
  ensureResidentReadOnly = (): HeadlessEmulator | null =>
    this.state.kind === 'disposed' ? null : this.ensureResident()

  /** Rehydrates if suspended and records activity; returns null when inactive/disposed. */
  activateResident = (): HeadlessEmulator | null => this.activateEmulator()

  private isInactive = (): boolean => this.readOnlyDisposed || this.state.kind === 'disposed'

  noteActivity(): void {
    if (!this.isInactive()) {
      this.idleSuspend.noteActivity()
    }
  }

  notePreconditionChanged(): void {
    this.idleSuspend.notePreconditionChanged()
  }

  noteSessionExited(): void {
    this.idleSuspend.noteSessionExited()
  }

  suspendNow(): boolean {
    return this.idleSuspend.suspendNow()
  }

  private activateEmulator(): HeadlessEmulator | null {
    if (this.isInactive()) {
      return null
    }
    const emulator = this.ensureResident()
    this.noteActivity()
    return emulator
  }

  write = (data: string): Promise<void> => this.activateEmulator()?.write(data) ?? Promise.resolve()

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
    if (!this.isInactive()) {
      this.ensureResident().clearScrollback()
      this.noteActivity()
    }
  }

  isCursorOnEmptyPromptLine = (): boolean =>
    this.state.kind === 'suspended' && this.state.checkpoint.preview
      ? this.state.checkpoint.preview.cursorOnEmptyPromptLine
      : (this.ensureResidentReadOnly()?.isCursorOnEmptyPromptLine() ?? false)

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

  private readSuspendedOrResident<T>(
    readSuspended: (checkpoint: SuspendedEmulatorCheckpoint) => T | null,
    readResident: (emulator: HeadlessEmulator) => T
  ): T | null {
    if (this.state.kind === 'disposed') {
      return null
    }
    const cached = this.state.kind === 'suspended' ? readSuspended(this.state.checkpoint) : null
    // Passive reads never record activity so periodic preview polling cannot pin idle TUIs resident.
    return cached ?? readResident(this.ensureResident())
  }

  getSnapshot = (opts: { scrollbackRows?: number } = {}): TerminalSnapshot | null =>
    this.readSuspendedOrResident(
      (checkpoint) => readSuspendedSnapshot(checkpoint, opts.scrollbackRows),
      (emulator) => emulator.getSnapshot(opts)
    )

  getVisibleProjection = (): BaseVisibleProjectionSnapshot | null =>
    this.readSuspendedOrResident(
      tryDecompressSuspendedVisibleProjection,
      projectResidentVisibleProjection
    )

  markDisposed(): void {
    this.readOnlyDisposed = true
    this.cancelTimer()
  }

  cancelTimer(): void {
    this.idleSuspend.cancel()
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
    this.state = { kind: 'resident', emulator }
    if (recoveredFromFailure) {
      this.idleSuspend.disable()
    } else {
      this.idleSuspend.arm()
    }
    return emulator
  }
}
