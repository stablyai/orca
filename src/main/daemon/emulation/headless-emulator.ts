import { buildFreshShellAfterHistorySequence } from '../../../shared/terminal/viewport/terminal-fresh-shell-viewport'
import type { ITerminalOptions, Terminal } from '@xterm/headless'
import type { SerializeAddon } from '@xterm/addon-serialize'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { loadXtermHeadless, loadXtermSerialize } from './headless-xterm-lazy'
import { activateOrcaTerminalUnicodeProvider } from '../../../shared/terminal/appearance/terminal-unicode-provider'
import { advancePreScannedPartialEscapeTail } from '../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import {
  CONPTY_DA1_RESPONSE,
  CONPTY_DA1_RESPONSE_WITHOUT_SIXEL
} from '../../../shared/terminal/protocol/queries/conpty-device-attributes'
import { resizeLikeOwnPty } from './conpty-reflow-viewport'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../shared/terminal/replay/terminal-scrollback-policy'
import type { TerminalViewAttributes } from '../../../shared/terminal/protocol/queries/terminal-view-attributes'
import {
  canSuspendHeadlessTerminal,
  flushHeadlessParseBarrier,
  installParserHooks,
  writeHeadlessParseBarrier
} from './headless-emulator-modes'
import {
  readHeadlessExtraSuspendState,
  restoreHeadlessExtraSuspendState,
  type HeadlessEmulatorExtraSuspendState
} from './headless-emulator-suspend-state'
import {
  buildHeadlessSnapshotMetadata,
  buildHeadlessTerminalSnapshot
} from './headless-emulator-snapshot'
import { restoreOscLinks, type RestoredOscLinks } from './headless-osc-link-ranges'
import { TerminalOscCwdTitleScanner } from './terminal-osc-cwd-title-scanner'
import {
  installTerminalViewAttributeResponder,
  type TerminalViewAttributeResponder
} from './terminal-view-attribute-responder'
import { installDeviceAttributesResponder } from './startup-device-attributes-responder'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import type { TerminalOscLinkRange } from '../../../shared/terminal/links/terminal-osc-link-ranges'
import { readTerminalCursorLineContext } from '../../../shared/terminal/input/terminal-cursor-line-context'
import type { TerminalPaneColumns } from '#shared/terminal/input/terminal-composer-draft'
import type { TerminalGridReadOptions } from '../../../shared/terminal/viewport/terminal-line-applied-columns'
import * as emulatorRows from './headless-terminal-rows'
import { noteParsedOutput } from './quiet-output-memory-release'

/** windowsPty: ConPTY repaints its own grid after a resize, so growing rows must not pull scrollback. */
export type HeadlessEmulatorOptions = Pick<ITerminalOptions, 'windowsPty'> & {
  cols: number
  rows: number
  scrollback?: number
  /** Only opted-in live writes may reply; daemon Session must never supply this sink. */
  onQueryReply?: (reply: string) => void
  pathFlavor?: 'posix' | 'win32'
  remotePosixFileUriAuthority?: boolean
  wslDistro?: string
  uncHost?: string | null
}

export type HeadlessEmulatorWriteOptions = {
  /** Opt in only for live chunks; seed, hydration and snapshot writes must never reply. */
  forwardQueryReplies?: boolean
  /** Pre-computed partial escape tail for this chunk; reused only when `before` matches current state. */
  preScannedEscapeTail?: { before: string; after: string }
  /** Pre-extracted OSC title from live ingestion; reused only when the chunk has no OSC 7 and ends cleanly. */
  preScannedOscTitle?: { title: string | null; cleanTail: boolean }
}

type TerminalWithSynchronousWrite = Terminal & {
  _core?: {
    writeSync?: (data: string) => void
    setWriteErrorReporter?: (
      report: (error: unknown, kind: 'discard' | 'notification') => void
    ) => void
  }
}

function writeCore(terminal: TerminalWithSynchronousWrite): TerminalWithSynchronousWrite['_core'] {
  return terminal._core
}

export class HeadlessEmulator {
  protected terminal: Terminal
  private _serializer: SerializeAddon | null = null
  private oscText: TerminalOscCwdTitleScanner
  private readonly pathFlavor?: 'posix' | 'win32'
  private readonly remotePosixFileUriAuthority: boolean
  private restoredOscLinks?: RestoredOscLinks
  private disposed = false
  private pendingAsyncWrites = 0
  private writeGapGeneration = 0
  private onQueryReply: ((reply: string) => void) | null
  private conptyDa1OverrideInstalled = false
  private viewAttributeResponder: TerminalViewAttributeResponder | null = null
  // Scope replies to their live chunk so replayed queries cannot reach the PTY.
  private queryReplyForwardingDepth = 0
  // serialize() omits parser state, so preserve an incomplete escape for the next live chunk.
  private partialEscapeTail = ''

  constructor(opts: HeadlessEmulatorOptions) {
    this.pathFlavor = opts.pathFlavor
    this.remotePosixFileUriAuthority = opts.remotePosixFileUriAuthority === true
    this.oscText = new TerminalOscCwdTitleScanner({
      pathFlavor: this.pathFlavor,
      remotePosixAuthority: this.remotePosixFileUriAuthority,
      wslDistro: opts.wslDistro,
      uncHost: opts.uncHost
    })
    this.terminal = new (loadXtermHeadless().Terminal)({
      cols: opts.cols,
      rows: opts.rows,
      scrollback: opts.scrollback ?? DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
      allowProposedApi: true,
      logLevel: 'off',
      // Match renderer kitty flag parsing and query responses.
      vtExtensions: { kittyKeyboard: true },
      windowsPty: opts.windowsPty ?? {}
    })

    // A notification after a complete parse must not skip the rest of this PTY frame.
    writeCore(this.terminal)?.setWriteErrorReporter?.((error, kind) => {
      if (kind === 'discard') {
        this.recordDiscard()
      } else {
        console.warn('[HeadlessEmulator] post-parse notification failed', error)
      }
    })
    installParserHooks(this.terminal)

    // Match renderer cell widths to prevent shifted snapshot rows.
    this.terminal.loadAddon(new Unicode11Addon())
    activateOrcaTerminalUnicodeProvider(this.terminal)

    // Unsolicited emulator replies could race the renderer into shell input.
    this.onQueryReply = opts.onQueryReply ?? null
    if (this.onQueryReply) {
      this.terminal.onData((reply) => this.emitQueryReply(reply))
    }
  }

  protected get serializer(): SerializeAddon {
    if (!this._serializer) {
      this._serializer = new (loadXtermSerialize().SerializeAddon)()
      this.terminal.loadAddon(this._serializer)
    }
    return this._serializer
  }

  /** ConPTY 1.22+ blocks at spawn awaiting a DA1 reply. */
  installConptyPrimaryDeviceAttributesOverride(rendersInlineImages: () => boolean): void {
    if (this.conptyDa1OverrideInstalled) {
      return
    }
    this.conptyDa1OverrideInstalled = true
    installDeviceAttributesResponder({
      parser: this.terminal.parser,
      response: () =>
        rendersInlineImages() ? CONPTY_DA1_RESPONSE : CONPTY_DA1_RESPONSE_WITHOUT_SIXEL,
      reply: (data) => this.emitQueryReply(data)
    })
  }

  /** Responder installers own disposal of handlers registered here. */
  get responderParser(): Terminal['parser'] {
    return this.terminal.parser
  }

  /** Headless xterm has no theme; use renderer attributes for replies, never in daemon Session. */
  installViewAttributeResponder(getBaseAttributes: () => TerminalViewAttributes | null): void {
    if (this.viewAttributeResponder) {
      return
    }
    this.viewAttributeResponder = installTerminalViewAttributeResponder({
      parser: this.terminal.parser,
      getBaseAttributes,
      emitReply: (reply) => this.emitQueryReply(reply)
    })
  }

  /** Match renderer cursor replies; pushed attributes supersede per-PTY color overrides. */
  applyPushedViewAttributes(attributes: TerminalViewAttributes): void {
    if (this.disposed) {
      return
    }
    this.terminal.options.cursorStyle = attributes.cursorStyle
    this.terminal.options.cursorBlink = attributes.cursorBlink
    this.viewAttributeResponder?.clearColorOverrides()
  }

  /** OSC 4/10/11/12 state a restore must apply; snapshots drop palette mutations. */
  get colorState(): ReturnType<TerminalViewAttributeResponder['exportColorState']> {
    return this.viewAttributeResponder?.exportColorState()
  }

  /** Restore kitty flags without allowing query replies. */
  applyKittyKeyboardFlags(flags: number): Promise<void> {
    if (!Number.isInteger(flags) || flags <= 0) {
      return Promise.resolve()
    }
    return this.write(`\x1b[=${flags};1u`)
  }

  private emitQueryReply(reply: string): void {
    if (this.queryReplyForwardingDepth > 0 && this.onQueryReply) {
      this.onQueryReply(reply)
    }
  }

  /** Prevent late replies from reaching a respawned PTY that reuses the session ID. */
  disableQueryReplyForwarding(): void {
    this.onQueryReply = null
  }

  writeFireAndForget(data: string): void {
    const generation = this.writeGapGeneration
    try {
      if (!this.disposed && !this.tryWriteSync(data)) {
        void this.write(data).catch((error: unknown) => {
          console.warn('[HeadlessEmulator] asynchronous write failed', error)
        })
      }
    } catch (error) {
      // Attached clients still need the raw bytes even if the mirror discarded this write.
      if (this.writeGapGeneration === generation) {
        throw error
      }
      console.warn('[HeadlessEmulator] synchronous write failed', error)
    }
  }

  write(data: string, opts?: HeadlessEmulatorWriteOptions): Promise<void> {
    if (this.disposed || (data && this.tryWriteSync(data, opts))) {
      return Promise.resolve()
    }
    if (!data) {
      return flushHeadlessParseBarrier(this.terminal, this.pendingAsyncWrites)
    }
    const forward = opts?.forwardQueryReplies === true
    this.oscText.scanOrApplyPreScanned(data, opts?.preScannedOscTitle)
    return new Promise<void>((resolve, reject) => {
      let settled = false
      let forwarding = false
      this.pendingAsyncWrites += 1
      const release = (): void => {
        settled = true
        this.pendingAsyncWrites -= 1
        this.queryReplyForwardingDepth -= forwarding ? 1 : 0
      }
      const parsed = (): void => {
        release()
        this.partialEscapeTail = advancePreScannedPartialEscapeTail(
          this.partialEscapeTail,
          data,
          opts?.preScannedEscapeTail
        )
        resolve()
      }
      parsed.onWriteFailure = (error: unknown) => {
        this.recordDiscard()
        release()
        reject(error)
      }
      try {
        if (forward) {
          writeHeadlessParseBarrier(this.terminal, () => {
            // The write may have been rejected before its barrier drained.
            if (!settled) {
              forwarding = true
              this.queryReplyForwardingDepth += 1
            }
          })
        }
        this.terminal.write(data, parsed)
      } catch (error) {
        if (!settled) {
          this.writeGapGeneration += 1
          release()
        }
        reject(error)
      }
    })
  }

  // Later writes can advance the stream sequence, but only a new model can repair missing output.
  get hasWriteGap(): boolean {
    return this.writeGapGeneration !== 0
  }

  private recordDiscard(): void {
    this.writeGapGeneration += 1
    this.partialEscapeTail = ''
  }

  get canSuspendSynchronously(): boolean {
    // Defer if partialEscapeTail is non-empty (even when xterm returned to ground state on a malformed sequence).
    return (
      !this.hasWriteGap &&
      this.partialEscapeTail.length === 0 &&
      canSuspendHeadlessTerminal(this.terminal, this.disposed, this.pendingAsyncWrites)
    )
  }

  /** Apply cold-restore bytes before snapshotting; return false if the private sync API is unavailable. */
  writeSync(data: string): boolean {
    return !this.disposed && this.tryWriteSync(data)
  }

  private tryWriteSync(data: string, opts?: HeadlessEmulatorWriteOptions): boolean {
    const core = writeCore(this.terminal)
    if (typeof core?.writeSync !== 'function') {
      return false
    }
    this.oscText.scanOrApplyPreScanned(data, opts?.preScannedOscTitle)
    const forwardDelta = opts?.forwardQueryReplies === true ? 1 : 0
    this.queryReplyForwardingDepth += forwardDelta
    try {
      core.writeSync(data)
    } finally {
      this.queryReplyForwardingDepth -= forwardDelta
    }
    this.partialEscapeTail = advancePreScannedPartialEscapeTail(
      this.partialEscapeTail,
      data,
      opts?.preScannedEscapeTail
    )
    noteParsedOutput(data.length)
    return true
  }

  resize(cols: number, rows: number): void {
    // Preserve row-indexed restored links on same-size resizes; only real resizes invalidate them.
    if (this.disposed || (this.terminal.cols === cols && this.terminal.rows === rows)) {
      return
    }
    this.restoredOscLinks = undefined
    const writeSync = this.partialEscapeTail ? null : (data: string) => void this.writeSync(data)
    resizeLikeOwnPty(this.terminal, cols, rows, writeSync)
  }

  // Report applied dimensions so the renderer can detect a dropped resize.
  getAppliedSize(): { cols: number; rows: number } {
    return { cols: this.terminal.cols, rows: this.terminal.rows }
  }

  freshShellAfterHistorySequence(): string {
    return buildFreshShellAfterHistorySequence(this.terminal)
  }

  getSnapshot(opts: { scrollbackRows?: number } = {}): TerminalSnapshot {
    const { cwd, lastTitle } = this.oscText
    return buildHeadlessTerminalSnapshot(
      this.terminal,
      this.serializer,
      cwd,
      lastTitle,
      this.restoredOscLinks,
      this.partialEscapeTail,
      opts
    )
  }

  getSnapshotMetadata() {
    return buildHeadlessSnapshotMetadata(this.terminal, this.oscText.cwd, this.oscText.lastTitle)
  }

  get isAlternateScreen(): boolean {
    return this.terminal.buffer.active.type === 'alternate'
  }

  /** Carry parser state across handoff so split escape sequences survive. */
  get partialEscapeTailAnsi(): string {
    return this.partialEscapeTail
  }

  isCursorOnEmptyPromptLine(): boolean {
    return !this.hasWriteGap && emulatorRows.isHeadlessCursorOnEmptyPromptLine(this.terminal)
  }

  getVisibleLines(): string[] {
    return emulatorRows.readHeadlessTerminalLines(this.terminal)
  }

  getBottomVisibleLines(maxNonBlank: number, maxRows: number): string[] {
    return emulatorRows.readHeadlessTerminalBottomLines(this.terminal, maxNonBlank, maxRows)
  }

  getVisibleRows(options?: TerminalGridReadOptions): emulatorRows.HeadlessTerminalRow[] {
    return emulatorRows.readHeadlessTerminalRows(this.terminal, undefined, options)
  }

  getVisibleRowBesidePane(row: number, pane: TerminalPaneColumns, text: string): string {
    return emulatorRows.readHeadlessTerminalRowBesidePane(this.terminal, row, pane, text)
  }

  getBufferTailRows(limit: number): emulatorRows.HeadlessTerminalRow[] {
    return emulatorRows.readHeadlessTerminalRows(this.terminal, limit)
  }

  private clearedActiveBuffer = false

  // A switch back from the alternate buffer can reveal an old composer verbatim.
  // Let xterm identify real erases (including split CSI), never bytes in an OSC title.
  trackComposerBuffer(): void {
    this.terminal.buffer.onBufferChange(() => {
      this.clearedActiveBuffer = false
    })
    this.terminal.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (params[0] === 2) {
        this.clearedActiveBuffer = true
      }
      return false
    })
  }

  get hasClearedActiveBuffer(): boolean {
    return this.clearedActiveBuffer
  }

  get hasPendingPaint(): boolean {
    return (
      this.pendingAsyncWrites > 0 ||
      !!this.partialEscapeTail ||
      this.isSynchronizedOutput ||
      this.hasWriteGap
    )
  }

  get isSynchronizedOutput(): boolean {
    return this.terminal.modes.synchronizedOutputMode
  }

  getVisibleBufferRange() {
    return emulatorRows.readHeadlessTerminalVisibleRange(this.terminal)
  }

  getCursorLineContext(rowsAbove = this.terminal.rows, options?: TerminalGridReadOptions) {
    return readTerminalCursorLineContext(this.terminal, rowsAbove, options)
  }

  getBufferTailLines(limit: number): string[] {
    return emulatorRows.readHeadlessTerminalLines(this.terminal, limit)
  }

  captureExtraSuspendState(): HeadlessEmulatorExtraSuspendState {
    const state = readHeadlessExtraSuspendState(this.terminal)
    // The title and cwd scanner still needs the OSC body when ST splits after ESC.
    if (this.oscText.scanTail) {
      state.oscScanTail = this.oscText.scanTail
    }
    return state
  }

  restoreExtraSuspendState(state: HeadlessEmulatorExtraSuspendState | undefined): void {
    restoreHeadlessExtraSuspendState(this.terminal, state)
    if (state?.oscScanTail !== undefined) {
      this.oscText.scanTail = state.oscScanTail
    }
  }

  getCwd(): string | null {
    return this.oscText.cwd
  }

  setCwd(cwd: string | null): void {
    this.oscText.cwd = cwd
  }

  setLastTitle(title: string): void {
    this.oscText.lastTitle = title
  }

  setRestoredOscLinks(links: TerminalOscLinkRange[] | undefined): void {
    this.restoredOscLinks = restoreOscLinks(this.terminal, links)
  }

  clearScrollback(): void {
    this.restoredOscLinks = undefined
    this.terminal.clear()
  }

  dispose(): void {
    this.disposed = true
    this.terminal.dispose()
  }
}
