import { buildFreshShellViewportSequence } from '../../../shared/terminal/viewport/terminal-fresh-shell-viewport'
import {
  resolveProcessExitCause,
  type TerminalExitCause
} from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { XtermConptyOptions } from '../../../shared/terminal/pty/native-process/xterm-conpty-options'
import { HeadlessEmulator } from '../emulation/headless-emulator'
import { StartupDeviceAttributesQueryFilter } from '../emulation/startup-device-attributes-responder'
import { normalizePtySize } from '../protocol/daemon-pty-size'
import type { PtyIngressEmission } from '../../../shared/terminal/pty/ingress/pty-startup-ingress-contract'
import type { PendingOutputRecord, TakePendingOutputResult } from '../protocol/daemon-rpc-contract'
import type {
  TerminalSnapshot,
  TerminalVisibleProjectionSnapshot
} from '../protocol/terminal-snapshot'
import type { TerminalOwner } from '../../../shared/terminal/pty/lifecycle/terminal-owner'
import type { SubprocessHandle } from './session-subprocess-handle'
import { nudgePowerShellPromptRepaint } from './session-powershell-prompt-repaint'
import { SessionEmulatorSlot } from './session-emulator-slot'
import type { EmulatorSuspendDiagnostics } from './suspended-emulator-checkpoint'

// Count UTF-16 units; even JSON escape expansion stays below the NDJSON line cap.
const PENDING_OUTPUT_MAX_BYTES = 2 * 1024 * 1024

export type AttachedClient = {
  token: symbol
  onData: (data: string, rawLength?: number, transformed?: boolean, seq?: number) => void
  onExit: (code: number, incarnationId: string, cause?: TerminalExitCause) => void
}

export type SessionOutputPlaneOptions = {
  cols: number
  rows: number
  scrollback?: number | undefined
  wslDistro?: string | undefined
  historySeedChunks?: readonly string[] | undefined
  historySeedAfterContent?: true | undefined
  windowsPty?: XtermConptyOptions | undefined
  /** Read ownership after the barrier scans bytes, keeping snapshot metadata aligned with the emulator. */
  getTerminalOwner?: (() => TerminalOwner | undefined) | undefined
  canSuspend?: (() => boolean) | undefined
  idleSuspendMs?: number | null | undefined
}

export class SessionOutputPlane {
  readonly historySeeded: boolean | undefined
  readonly historySeedShellPosition: string | undefined
  private readonly emulatorSlot: SessionEmulatorSlot
  private readonly canSuspendExternal: (() => boolean) | undefined
  private readonly readTerminalOwner: (() => TerminalOwner | undefined) | undefined
  private attachedClients: AttachedClient[] = []
  private pendingOutputRecords: PendingOutputRecord[] = []
  private pendingOutputBytes = 0
  private pendingOutputOverflowed = false
  private pendingOutputSeq = 0
  private _outputSequence = 0
  // Main counts a new session's stream from its first attach, so bytes emitted before it (ConPTY's startup preamble) stay out of the sequence.
  private streamOpened = false
  private deviceAttributesQueryFilter: StartupDeviceAttributesQueryFilter | null = null
  private disposed = false

  constructor(opts: SessionOutputPlaneOptions) {
    const size = normalizePtySize(opts.cols, opts.rows)
    const recreateOptions = {
      scrollback: opts.scrollback,
      wslDistro: opts.wslDistro,
      ...(opts.windowsPty ? { windowsPty: opts.windowsPty } : {})
    }
    const emulator = new HeadlessEmulator({
      cols: size.cols,
      rows: size.rows,
      ...recreateOptions
      // Keep the emulator silent; the shell-ready barrier separately owns startup DA1 replies.
    })
    // Seed before subscribing to synchronous shell output; stop at any failed chunk to avoid a torn stream.
    const chunks = opts.historySeedChunks
    const legacyPosition = buildFreshShellViewportSequence(size.rows, false)
    // The fallback is ASCII and the transfer keeps it intact in the final seed chunk.
    const replacePosition = opts.historySeedAfterContent && chunks?.at(-1)?.endsWith(legacyPosition)
    if (chunks) {
      let seeded = true
      for (let i = 0; i < chunks.length && seeded; i += 1) {
        const chunk =
          replacePosition && i === chunks.length - 1
            ? chunks[i].slice(0, -legacyPosition.length)
            : chunks[i]
        seeded = emulator.writeSync(chunk)
      }
      this.historySeeded = seeded
    }
    if (this.historySeeded && replacePosition) {
      const position = emulator.freshShellAfterHistorySequence()
      this.historySeeded = emulator.writeSync(position)
      if (this.historySeeded) {
        this.historySeedShellPosition = position
      }
    }
    this.canSuspendExternal = opts.canSuspend
    this.readTerminalOwner = opts.getTerminalOwner
    // Avoid closures over constructor locals so suspended checkpoints never retain the initial emulator.
    this.emulatorSlot = new SessionEmulatorSlot({
      emulator,
      recreateOptions,
      canSuspend: this.canSuspendEmulator,
      idleSuspendMs: opts.idleSuspendMs
    })
  }

  private readonly canSuspendEmulator = (): boolean =>
    !this.disposed &&
    this.deviceAttributesQueryFilter === null &&
    (this.canSuspendExternal?.() ?? true)

  get responderParser(): HeadlessEmulator['responderParser'] {
    return this.emulatorSlot.responderParser
  }

  getEmulatorDiagnostics = (): EmulatorSuspendDiagnostics => this.emulatorSlot.diagnostics
  noteActivity = (): void => this.emulatorSlot.noteActivity()
  noteSessionExited = (): void => this.emulatorSlot.noteSessionExited()
  suspendEmulatorIfIdle = (): boolean => this.emulatorSlot.suspendNow()

  get hasAttachedClients(): boolean {
    return this.attachedClients.length > 0
  }

  attachClient(client: Omit<AttachedClient, 'token'>): symbol {
    const token = Symbol('attach')
    this.streamOpened = true
    this.attachedClients.push({ token, ...client })
    return token
  }

  detachClient(token: symbol): void {
    const idx = this.attachedClients.findIndex((c) => c.token === token)
    if (idx !== -1) {
      this.attachedClients.splice(idx, 1)
    }
  }

  /** The caller must release producer flow control separately. */
  clearClients(): void {
    this.attachedClients = []
  }

  snapshotClients(): AttachedClient[] {
    return this.attachedClients.slice()
  }

  broadcastExit(code: number, incarnationId: string, cause?: TerminalExitCause): void {
    // Older subprocess handles may report an exit code without a cause.
    const resolved = cause ?? resolveProcessExitCause({ exitCode: code })
    for (const client of this.attachedClients) {
      client.onExit(code, incarnationId, resolved)
    }
  }

  resize(cols: number, rows: number): void {
    this.emulatorSlot.resize(cols, rows)
    // Preserve emulator apply order so recovery reflows at the same stream position.
    this.record({ kind: 'resize', cols, rows })
  }

  clearScrollback(subprocess: SubprocessHandle, isGatingWrites: boolean): void {
    if (this.disposed) {
      return
    }
    this.emulatorSlot.clearScrollback()
    this.record({ kind: 'clear' })
    subprocess.clear?.()
    nudgePowerShellPromptRepaint({
      subprocess,
      isGatingWrites,
      isCursorOnEmptyPromptLine: () => this.isCursorOnEmptyPromptLine()
    })
  }

  /** Ground emulator and recovery records only; attached renderers perform their own reset. */
  applyInputModeGround(ground: string): void {
    if (this.disposed) {
      return
    }
    this.emulatorSlot.write(ground)
    this.record({ kind: 'output', data: ground })
  }

  isCursorOnEmptyPromptLine = (): boolean => this.emulatorSlot.isCursorOnEmptyPromptLine()
  getCwd = (): string | null => this.emulatorSlot.getCwd()
  getTerminalOwner = (): TerminalOwner | undefined => this.readTerminalOwner?.()

  /** Fence prior async writes before taking a snapshot of the model. */
  flushParsedWrites(): Promise<void> {
    return this.disposed ? Promise.resolve() : this.emulatorSlot.flushParsedWrites()
  }

  getSnapshot(opts: { scrollbackRows?: number } = {}): TerminalSnapshot | null {
    const base = this.disposed ? null : this.emulatorSlot.getSnapshot(opts)
    if (!base) {
      return null
    }
    const terminalOwner = this.readTerminalOwner?.()
    return {
      ...base,
      ...(terminalOwner ? { terminalOwner } : {}),
      ...(this.historySeedShellPosition
        ? { historySeedShellPosition: this.historySeedShellPosition }
        : {}),
      outputSequence: this._outputSequence
    }
  }

  getVisibleProjection(): TerminalVisibleProjectionSnapshot | null {
    const base = this.disposed ? null : this.emulatorSlot.getVisibleProjection()
    if (!base) {
      return null
    }
    const terminalOwner = this.readTerminalOwner?.()
    return {
      ...base,
      ...(terminalOwner ? { terminalOwner } : {}),
      outputSequence: this._outputSequence
    }
  }

  getPartialEscapeTailAnsi = (): string =>
    this.disposed ? '' : this.emulatorSlot.getPartialEscapeTailAnsi()

  // Report applied dimensions so the renderer can detect dropped resizes.
  getAppliedSize = (): { cols: number; rows: number } | null =>
    this.disposed ? null : this.emulatorSlot.getAppliedSize()

  /** Filter startup DA1 queries already answered by the shell-ready barrier. */
  installDeviceAttributesFilter(): void {
    this.deviceAttributesQueryFilter = new StartupDeviceAttributesQueryFilter()
  }

  /** Return query authority and any held partial query to the renderer. */
  releaseDeviceAttributesFilter(): void {
    const pending = this.deviceAttributesQueryFilter?.release() ?? ''
    this.deviceAttributesQueryFilter = null
    this.emulatorSlot.notePreconditionChanged()
    if (pending.length === 0) {
      return
    }
    this.record({ kind: 'output', data: pending })
    for (const client of this.attachedClients) {
      client.onData(pending, 0, true, this._outputSequence)
    }
  }

  emit(emission: PtyIngressEmission): void {
    let { data } = emission
    const rawLength = emission.rawEndSeq - emission.rawStartSeq
    // Count raw input even when thinning drops bytes so snapshots and renderer tail deduplication align.
    if (this.streamOpened) {
      this._outputSequence += rawLength
    }
    if (data.length > 0) {
      this.emulatorSlot.write(data)
      data = this.deviceAttributesQueryFilter?.accept(data) ?? data
    }
    if (data.length > 0) {
      this.record({ kind: 'output', data })
    }

    for (const client of this.attachedClients) {
      if (emission.transformed || rawLength !== data.length) {
        client.onData(data, rawLength, true, this._outputSequence)
      } else {
        client.onData(data)
      }
    }
  }

  record(record: PendingOutputRecord): void {
    if (this.pendingOutputOverflowed) {
      return
    }
    const bytes = record.kind === 'output' ? record.data.length : 8
    if (this.pendingOutputBytes + bytes > PENDING_OUTPUT_MAX_BYTES) {
      this.pendingOutputRecords = []
      this.pendingOutputBytes = 0
      this.pendingOutputOverflowed = true
      return
    }
    // Coalesce small adjacent output records to reduce RPC and log-frame overhead.
    const last = this.pendingOutputRecords.at(-1)
    if (record.kind === 'output' && last?.kind === 'output' && last.data.length < 64 * 1024) {
      last.data += record.data
    } else {
      this.pendingOutputRecords.push(record)
    }
    this.pendingOutputBytes += bytes
  }

  /** Drain and snapshot in one synchronous turn so no PTY bytes can be replayed twice. */
  takePendingOutput(
    includeSnapshot: boolean,
    releasedHeldBytes: string,
    takeSnapshot: () => TerminalSnapshot | null
  ): TakePendingOutputResult {
    // Capture the snapshot before clearing pending records so a snapshot failure never drops records.
    const snapshot = includeSnapshot ? takeSnapshot() : null
    const records = this.pendingOutputRecords
    const overflowed = this.pendingOutputOverflowed
    this.pendingOutputRecords = []
    this.pendingOutputBytes = 0
    this.pendingOutputOverflowed = false
    // Empty incremental takes are not persisted; advancing them would create a false reattach gap.
    if (includeSnapshot || records.length > 0 || overflowed) {
      this.pendingOutputSeq += 1
    }
    return {
      records: includeSnapshot
        ? releasedHeldBytes
          ? [{ kind: 'output', data: releasedHeldBytes }]
          : []
        : records,
      ...(includeSnapshot ? { drainedRecords: records } : {}),
      seq: this.pendingOutputSeq,
      overflowed,
      snapshot
    }
  }

  /** Invalidate the read surface without freeing the emulator yet. */
  markDisposed(): void {
    this.disposed = true
    this.emulatorSlot.markDisposed()
  }

  disposeEmulator(): void {
    this.pendingOutputRecords = []
    this.pendingOutputBytes = 0
    this.pendingOutputOverflowed = false
    this.deviceAttributesQueryFilter = null
    this.emulatorSlot.dispose()
  }
}
