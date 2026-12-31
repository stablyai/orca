import type { ReplySnapshotOptions } from '../emulation/reply-sized-snapshot'
import {
  resolveProcessExitCause,
  type TerminalExitCause
} from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { XtermConptyOptions } from '../../../shared/terminal/pty/native-process/xterm-conpty-options'
import type { HeadlessEmulator } from '../emulation/headless-emulator'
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

export type SessionOutputPlaneOptions = {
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
  private attachedClients: AttachedClient[]
  private readonly pendingOutput: SessionPendingOutputBuffer
  private _outputSequence: number
  // Main counts a new session's stream from its first attach, so bytes emitted before it (ConPTY's startup preamble) stay out of the sequence.
  private streamOpened: boolean
  private deviceAttributesQueryFilter: StartupDeviceAttributesQueryFilter | null
  private disposed: boolean

  constructor(opts: SessionOutputPlaneOptions) {
    this.attachedClients = []
    this._outputSequence = 0
    this.streamOpened = false
    this.deviceAttributesQueryFilter = null
    this.disposed = false
    this.pendingOutput = new SessionPendingOutputBuffer(() =>
      this.emulatorSlot.getSnapshot({ scrollbackRows: 0 })
    )
    const size = normalizePtySize(opts.cols, opts.rows)
    const recreateOptions = opts.windowsPty
      ? {
          scrollback: opts.scrollback,
          wslDistro: opts.wslDistro,
          uncHost: opts.uncHost,
          windowsPty: opts.windowsPty
        }
      : {
          scrollback: opts.scrollback,
          wslDistro: opts.wslDistro,
          uncHost: opts.uncHost
        }
    this.canSuspendExternal = opts.canSuspend
    this.readTerminalOwner = opts.getTerminalOwner
    const canSuspend = (): boolean => this.canSuspendEmulator()
    if (opts.handoverState) {
      const h = opts.handoverState
      this.historySeeded = h.historySeeded
      this.historySeedShellPosition = h.historySeedShellPosition
      this._outputSequence = h.outputSequence
      this.streamOpened = h.streamOpened
      this.pendingOutput.hydrate(h)
      this.emulatorSlot = new SessionEmulatorSlot({
        initialCheckpoint: h.checkpoint,
        recreateOptions,
        canSuspend,
        idleSuspendMs: opts.idleSuspendMs
      })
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
      canSuspend,
      idleSuspendMs: opts.idleSuspendMs
    })
  }

  exportHandoverState(): OutputPlaneHandoverState | null {
    return buildOutputPlaneHandoverState({
      checkpoint: this.emulatorSlot.exportCheckpoint(),
      outputSequence: this._outputSequence,
      streamOpened: this.streamOpened,
      pendingOutputRecords: this.pendingOutput.records,
      pendingOutputSeq: this.pendingOutput.seq,
      pendingOutputOverflowed: this.pendingOutput.overflowed,
      historySeeded: this.historySeeded,
      historySeedShellPosition: this.historySeedShellPosition
    })
  }

  private canSuspendEmulator(): boolean {
    return (
      !this.disposed &&
      this.deviceAttributesQueryFilter === null &&
      (this.canSuspendExternal?.() ?? true)
    )
  }

  get responderParser(): HeadlessEmulator['responderParser'] {
    return this.emulatorSlot.responderParser
  }

  getEmulatorDiagnostics(): EmulatorSuspendDiagnostics {
    return this.emulatorSlot.diagnostics
  }

  noteActivity(): void {
    this.emulatorSlot.noteActivity()
  }

  noteSessionExited(): void {
    this.emulatorSlot.noteSessionExited()
  }

  suspendEmulatorIfIdle(): boolean {
    return this.emulatorSlot.suspendNow()
  }

  get hasAttachedClients(): boolean {
    return this.attachedClients.length > 0
  }

  attachClient(client: Omit<AttachedClient, 'token'>): symbol {
    const token = Symbol('attach')
    this.streamOpened = true
    this.attachedClients.push({ token, onData: client.onData, onExit: client.onExit })
    return token
  }

  detachClient(token: symbol): void {
    const clients = this.attachedClients
    for (let i = 0; i < clients.length; i += 1) {
      if (clients[i]!.token === token) {
        clients.splice(i, 1)
        return
      }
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

  isCursorOnEmptyPromptLine(): boolean {
    return this.emulatorSlot.isCursorOnEmptyPromptLine()
  }

  getCwd(): string | null {
    return this.emulatorSlot.getCwd()
  }

  getTerminalOwner(): TerminalOwner | undefined {
    return this.readTerminalOwner?.()
  }

  /** Fence prior async writes before taking a snapshot of the model. */
  flushParsedWrites(): Promise<void> {
    return this.disposed ? Promise.resolve() : this.emulatorSlot.flushParsedWrites()
  }

  getSnapshot(opts: ReplySnapshotOptions = {}): TerminalSnapshot | null {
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
    if (terminalOwner) {
      return {
        cols: base.cols,
        rows: base.rows,
        cwd: base.cwd,
        modes: base.modes,
        lastTitle: base.lastTitle,
        visibleProjection: base.visibleProjection,
        terminalOwner,
        outputSequence: this._outputSequence
      }
    }
    return {
      cols: base.cols,
      rows: base.rows,
      cwd: base.cwd,
      modes: base.modes,
      lastTitle: base.lastTitle,
      visibleProjection: base.visibleProjection,
      outputSequence: this._outputSequence
    }
  }

  getPartialEscapeTailAnsi(): string {
    return this.disposed ? '' : this.emulatorSlot.getPartialEscapeTailAnsi()
  }

  // Report applied dimensions so the renderer can detect dropped resizes.
  getAppliedSize(): { cols: number; rows: number } | null {
    return this.disposed ? null : this.emulatorSlot.getAppliedSize()
  }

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

    const clients = this.attachedClients
    const transformed = emission.transformed || rawLength !== data.length
    for (let i = 0; i < clients.length; i += 1) {
      if (transformed) {
        clients[i]!.onData(data, rawLength, true, this._outputSequence)
      } else {
        clients[i]!.onData(data)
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
