import type { ReplySnapshotOptions } from '../emulation/reply-sized-snapshot'
import {
  resolveProcessExitCause,
  type TerminalExitCause
} from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { XtermConptyOptions } from '#shared/terminal/pty/native-process/xterm-conpty-options'
import type { HeadlessEmulator } from '../emulation/headless-emulator'
import type { SavedKittyImage } from '../emulation/kitty-image-screens'
import { StartupDeviceAttributesQueryFilter } from '../emulation/startup-device-attributes-responder'
import { normalizePtySize } from '../protocol/daemon-pty-size'
import type { PtyIngressEmission } from '#shared/terminal/pty/ingress/pty-startup-ingress-contract'
import type { PendingOutputRecord, TakePendingOutputResult } from '../protocol/daemon-rpc-contract'
import type {
  TerminalSnapshot,
  TerminalVisibleProjectionSnapshot
} from '../protocol/terminal-snapshot'
import type { TerminalOwner } from '#shared/terminal/pty/lifecycle/terminal-owner'
import type { SubprocessHandle } from './session-subprocess-handle'
import { nudgePowerShellPromptRepaint } from './session-powershell-prompt-repaint'
import { SessionEmulatorSlot } from './session-emulator-slot'
import {
  buildOutputPlaneHandoverState,
  createSeededHeadlessEmulator,
  type OutputPlaneHandoverHydration,
  type OutputPlaneHandoverState
} from './session-handover-state'
import { SessionPendingOutputBuffer } from './session-pending-output'
import type { EmulatorSuspendDiagnostics } from './suspended-emulator-checkpoint'

export type AttachedClient = {
  token: symbol
  onData: (data: string, rawLength?: number, transformed?: boolean, seq?: number) => void
  onExit: (code: number, incarnationId: string, cause?: TerminalExitCause) => void
}

type SessionOutputPlaneOptions = {
  cols: number
  rows: number
  scrollback?: number | undefined
  wslDistro?: string | undefined
  uncHost?: string | null | undefined
  historySeedChunks?: readonly string[] | undefined
  historySeedAfterContent?: true | undefined
  windowsPty?: XtermConptyOptions | undefined
  /** Read ownership after the barrier scans bytes, keeping snapshot metadata aligned with the emulator. */
  getTerminalOwner?: (() => TerminalOwner | undefined) | undefined
  canSuspend?: (() => boolean) | undefined
  idleSuspendMs?: number | null | undefined
  handoverState?: OutputPlaneHandoverHydration | undefined
}

export class SessionOutputPlane {
  readonly historySeeded: boolean | undefined
  readonly historySeedShellPosition: string | undefined
  private readonly emulatorSlot: SessionEmulatorSlot
  private readonly canSuspendExternal: (() => boolean) | undefined
  private readonly readTerminalOwner: (() => TerminalOwner | undefined) | undefined
  private attachedClients: AttachedClient[] = []
  private readonly pendingOutput = new SessionPendingOutputBuffer(
    () => this.emulatorSlot.getSnapshot({ scrollbackRows: 0 }),
    () => this.emulatorSlot.isAlternateScreen()
  )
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
      uncHost: opts.uncHost,
      ...(opts.windowsPty ? { windowsPty: opts.windowsPty } : {})
    }
    this.canSuspendExternal = opts.canSuspend
    this.readTerminalOwner = opts.getTerminalOwner
    if (opts.handoverState) {
      const h = opts.handoverState
      this.historySeeded = h.historySeeded
      this.historySeedShellPosition = h.historySeedShellPosition
      this._outputSequence = h.outputSequence
      this.streamOpened = h.streamOpened
      this.emulatorSlot = new SessionEmulatorSlot({
        initialCheckpoint: h.checkpoint,
        initialImages: h.images,
        recreateOptions,
        canSuspend: this.canSuspendEmulator,
        idleSuspendMs: opts.idleSuspendMs
      })
      this.pendingOutput.hydrate(h)
      return
    }
    const seeded = createSeededHeadlessEmulator({
      cols: size.cols,
      rows: size.rows,
      recreateOptions,
      historySeedChunks: opts.historySeedChunks,
      historySeedAfterContent: opts.historySeedAfterContent
    })
    this.historySeeded = seeded.historySeeded
    this.historySeedShellPosition = seeded.historySeedShellPosition
    this.emulatorSlot = new SessionEmulatorSlot({
      emulator: seeded.emulator,
      recreateOptions,
      canSuspend: this.canSuspendEmulator,
      idleSuspendMs: opts.idleSuspendMs
    })
  }

  exportHandoverState(): OutputPlaneHandoverState | null {
    return buildOutputPlaneHandoverState({
      checkpoint: this.emulatorSlot.exportCheckpoint(),
      images: this.emulatorSlot.exportImages(),
      outputSequence: this._outputSequence,
      streamOpened: this.streamOpened,
      pendingOutputRecords: this.pendingOutput.records,
      pendingOutputSeq: this.pendingOutput.seq,
      pendingOutputOverflowed: this.pendingOutput.overflowed,
      pendingOutputClearSeq: this.pendingOutput.lastClearSeq,
      pendingOutputParts: this.pendingOutput.overflowParts,
      historySeeded: this.historySeeded,
      historySeedShellPosition: this.historySeedShellPosition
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

  /** Returns whether PowerShell's Ctrl+L already asked the program to redraw. */
  clearScrollback(subprocess: SubprocessHandle, isGatingWrites: boolean): boolean {
    if (this.disposed) {
      return false
    }
    this.emulatorSlot.clearScrollback()
    this.record({ kind: 'clear' })
    subprocess.clear?.()
    return nudgePowerShellPromptRepaint({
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
    this.emulatorSlot.writeFireAndForget(ground)
    this.record({ kind: 'output', data: ground })
  }

  isCursorOnEmptyPromptLine = (): boolean => this.emulatorSlot.isCursorOnEmptyPromptLine()
  getCwd = (): string | null => this.emulatorSlot.getCwd()
  getTerminalOwner = (): TerminalOwner | undefined => this.readTerminalOwner?.()

  /** Fence prior async writes before taking a snapshot of the model. */
  flushParsedWrites(): Promise<void> {
    return this.disposed ? Promise.resolve() : this.emulatorSlot.flushParsedWrites()
  }

  getSnapshot(opts: ReplySnapshotOptions = {}): TerminalSnapshot | null {
    const base = this.disposed ? null : this.emulatorSlot.getSnapshot(opts)
    if (!base) {
      return null
    }
    this.emulatorSlot.markImages(this._outputSequence)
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

  /** What the text of the snapshot at `paintedSeq` cannot carry. */
  getImages = (paintedSeq?: number): SavedKittyImage[] =>
    this.disposed ? [] : this.emulatorSlot.saveImages(paintedSeq)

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
      this.emulatorSlot.writeFireAndForget(data)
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
    this.pendingOutput.record(record)
  }

  /** Drain and snapshot in one synchronous turn so no PTY bytes can be replayed twice. */
  takePendingOutput(
    includeSnapshot: boolean,
    releasedHeldBytes: string,
    takeSnapshot: (besideBytes: () => number) => TerminalSnapshot | null,
    wantsOverflowTail?: boolean
  ): TakePendingOutputResult {
    return this.pendingOutput.take(
      includeSnapshot,
      releasedHeldBytes,
      takeSnapshot,
      wantsOverflowTail
    )
  }

  /** Invalidate the read surface without freeing the emulator yet. */
  markDisposed(): void {
    this.disposed = true
    this.emulatorSlot.markDisposed()
  }

  disposeEmulator(): void {
    this.pendingOutput.clear()
    this.deviceAttributesQueryFilter = null
    this.emulatorSlot.dispose()
  }
}
