import { buildFreshShellAfterHistorySequence } from '../../../shared/terminal/viewport/terminal-fresh-shell-viewport'
import './xterm-env-polyfill'
import { Terminal, type ITerminalOptions } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { activateOrcaTerminalUnicodeProvider } from '../../../shared/terminal/appearance/terminal-unicode-provider'
import {
  readSavedCursorRegister,
  serializeWithAbsoluteCursor
} from '../../../shared/terminal/replay/terminal-serialize-absolute-cursor'
import { advancePreScannedPartialEscapeTail } from '../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import { CONPTY_DA1_RESPONSE } from '../../../shared/terminal/protocol/queries/conpty-device-attributes'
import { resizeLikeOwnPty } from './conpty-reflow-viewport'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '../../../shared/terminal/replay/terminal-scrollback-policy'
import type { TerminalViewAttributes } from '../../../shared/terminal/protocol/queries/terminal-view-attributes'
import { collectHeadlessOscLinkRanges } from './headless-osc-link-ranges'
import { readTerminalModes, trackModifyOtherKeys } from './headless-emulator-modes'
import { buildRehydrateSequences } from './terminal-mode-rehydrate-sequences'
import { TerminalOscCwdTitleScanner } from './terminal-osc-cwd-title-scanner'
import { buildFrameRestoreSnapshotFields } from './terminal-frame-restore-sequences'
import { splitTerminalSnapshotAnsi } from './terminal-snapshot-ansi-buffers'
import {
  installTerminalViewAttributeResponder,
  type TerminalViewAttributeResponder
} from './terminal-view-attribute-responder'
import { installDeviceAttributesResponder } from './startup-device-attributes-responder'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import type { TerminalOscLinkRange } from '../../../shared/terminal/links/terminal-osc-link-ranges'
import { readTerminalCursorLineContext } from '../../../shared/terminal/input/terminal-cursor-line-context'
import type { TerminalGridReadOptions } from '../../../shared/terminal/viewport/terminal-line-applied-columns'
import {
  readHeadlessTerminalRows,
  readHeadlessTerminalBottomLines,
  readHeadlessTerminalLines,
  readHeadlessTerminalVisibleRange,
  type HeadlessTerminalRow
} from './headless-terminal-rows'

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
}

export type HeadlessEmulatorWriteOptions = {
  /** Opt in only for live chunks; seed, hydration and snapshot writes must never reply. */
  forwardQueryReplies?: boolean
  /** Pre-computed partial escape tail for this chunk; reused only when `before` matches current state. */
  preScannedEscapeTail?: { before: string; after: string }
  /** Pre-extracted OSC title from live ingestion; reused only when the chunk has no OSC 7 and ends cleanly. */
  preScannedOscTitle?: { title: string | null; cleanTail: boolean }
}

type TerminalWithSynchronousWrite = Terminal & { _core?: { writeSync?: (data: string) => void } }

export class HeadlessEmulator {
  protected terminal: Terminal
  protected serializer: SerializeAddon
  private oscText: TerminalOscCwdTitleScanner
  private readonly pathFlavor?: 'posix' | 'win32'
  private readonly remotePosixFileUriAuthority: boolean
  private restoredOscLinks: TerminalOscLinkRange[] = []
  private disposed = false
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
      wslDistro: opts.wslDistro
    })
    this.terminal = new Terminal({
      cols: opts.cols,
      rows: opts.rows,
      scrollback: opts.scrollback ?? DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
      allowProposedApi: true,
      logLevel: 'off',
      // Match renderer kitty flag parsing and query responses.
      vtExtensions: { kittyKeyboard: true },
      windowsPty: opts.windowsPty ?? {}
    })

    this.serializer = new SerializeAddon()
    this.terminal.loadAddon(this.serializer)
    trackModifyOtherKeys(this.terminal)

    // Match renderer cell widths to prevent shifted snapshot rows.
    this.terminal.loadAddon(new Unicode11Addon())
    activateOrcaTerminalUnicodeProvider(this.terminal)

    // Unsolicited emulator replies could race the renderer into shell input.
    this.onQueryReply = opts.onQueryReply ?? null
    if (this.onQueryReply) {
      this.terminal.onData((reply) => this.emitQueryReply(reply))
    }
  }

  /** ConPTY 1.22+ blocks at spawn awaiting a DA1 reply. */
  installConptyPrimaryDeviceAttributesOverride(): void {
    if (this.conptyDa1OverrideInstalled) {
      return
    }
    this.conptyDa1OverrideInstalled = true
    installDeviceAttributesResponder({
      parser: this.terminal.parser,
      response: CONPTY_DA1_RESPONSE,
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

  write(data: string, opts: HeadlessEmulatorWriteOptions = {}): Promise<void> {
    if (this.disposed || this.tryWriteSync(data, opts)) {
      return Promise.resolve()
    }
    const forwardQueryReplies = opts.forwardQueryReplies === true
    const { preScannedEscapeTail, preScannedOscTitle } = opts
    this.oscText.scanOrApplyPreScanned(data, preScannedOscTitle)
    // The empty-write callback opens forwarding at this chunk’s position in xterm’s async FIFO.
    if (forwardQueryReplies) {
      this.terminal.write('', () => {
        this.queryReplyForwardingDepth += 1
      })
    }
    return new Promise<void>((resolve) => {
      this.terminal.write(data, () => {
        if (forwardQueryReplies) {
          this.queryReplyForwardingDepth -= 1
        }
        this.partialEscapeTail = advancePreScannedPartialEscapeTail(
          this.partialEscapeTail,
          data,
          preScannedEscapeTail
        )
        resolve()
      })
    })
  }

  /** Apply cold-restore bytes before snapshotting; return false if the private sync API is unavailable. */
  writeSync(data: string): boolean {
    return !this.disposed && this.tryWriteSync(data)
  }

  private tryWriteSync(data: string, opts: HeadlessEmulatorWriteOptions = {}): boolean {
    const core = (this.terminal as TerminalWithSynchronousWrite)._core
    if (typeof core?.writeSync !== 'function') {
      return false
    }
    this.oscText.scanOrApplyPreScanned(data, opts.preScannedOscTitle)
    const forwardQueryReplies = opts.forwardQueryReplies === true
    if (forwardQueryReplies) {
      this.queryReplyForwardingDepth += 1
    }
    // Queued PTY writes could leave a snapshot with half-cleared TUI rows.
    try {
      core.writeSync(data)
    } finally {
      if (forwardQueryReplies) {
        this.queryReplyForwardingDepth -= 1
      }
    }
    this.partialEscapeTail = advancePreScannedPartialEscapeTail(
      this.partialEscapeTail,
      data,
      opts.preScannedEscapeTail
    )
    return true
  }

  resize(cols: number, rows: number): void {
    // Preserve row-indexed restored links on same-size resizes; only real resizes invalidate them.
    if (this.disposed || (this.terminal.cols === cols && this.terminal.rows === rows)) {
      return
    }
    this.restoredOscLinks = []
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
    const metadata = this.getSnapshotMetadata()
    const { modes } = metadata
    // Absolute cursor restore avoids wrap-pending drift; carry the saved register for DECRC.
    const serializedAnsi = serializeWithAbsoluteCursor(
      this.serializer,
      this.terminal,
      { scrollback: opts.scrollbackRows },
      readSavedCursorRegister(this.terminal)
    )
    const { snapshotAnsi, scrollbackAnsi } = splitTerminalSnapshotAnsi(serializedAnsi, modes)
    return {
      snapshotAnsi,
      scrollbackAnsi,
      oscLinks: collectHeadlessOscLinkRanges(
        this.terminal,
        opts.scrollbackRows,
        this.restoredOscLinks
      ),
      rehydrateSequences: buildRehydrateSequences(modes),
      ...buildFrameRestoreSnapshotFields(this.serializer, this.terminal, modes),
      ...metadata,
      scrollbackLines: this.terminal.buffer.normal.length - this.terminal.rows,
      // Restore this last so the next live chunk completes the incomplete escape.
      ...(this.partialEscapeTail.length > 0
        ? { pendingEscapeTailAnsi: this.partialEscapeTail }
        : {})
    }
  }

  getSnapshotMetadata() {
    return {
      ...this.getAppliedSize(),
      modes: readTerminalModes(this.terminal),
      cwd: this.oscText.cwd,
      lastTitle: this.oscText.lastTitle ?? undefined
    }
  }

  get isAlternateScreen(): boolean {
    return this.terminal.buffer.active.type === 'alternate'
  }

  /** Carry parser state across handoff so split escape sequences survive. */
  get partialEscapeTailAnsi(): string {
    return this.partialEscapeTail
  }

  /** Ctrl+L is safe at an empty PSReadLine prompt; PowerShell’s continuation prompt (>>) is excluded. */
  isCursorOnEmptyPromptLine(): boolean {
    const buffer = this.terminal.buffer.active
    const line = buffer.getLine(buffer.baseY + buffer.cursorY)
    if (!line) {
      return false
    }
    const upToCursor = line.translateToString(true, 0, buffer.cursorX).trimEnd()
    const fullLine = line.translateToString(true).trimEnd()
    return fullLine === upToCursor && upToCursor.endsWith('>') && !upToCursor.endsWith('>>')
  }

  getVisibleLines(): string[] {
    return readHeadlessTerminalLines(this.terminal)
  }

  getBottomVisibleLines(maxNonBlank: number, maxRows: number): string[] {
    return readHeadlessTerminalBottomLines(this.terminal, maxNonBlank, maxRows)
  }

  getVisibleRows(options?: TerminalGridReadOptions): HeadlessTerminalRow[] {
    return readHeadlessTerminalRows(this.terminal, undefined, options)
  }

  getBufferTailRows(limit: number): HeadlessTerminalRow[] {
    return readHeadlessTerminalRows(this.terminal, limit)
  }

  get isSynchronizedOutput(): boolean {
    return this.terminal.modes.synchronizedOutputMode
  }

  getVisibleBufferRange() {
    return readHeadlessTerminalVisibleRange(this.terminal)
  }

  getCursorLineContext(rowsAbove = this.terminal.rows, options?: TerminalGridReadOptions) {
    return readTerminalCursorLineContext(this.terminal, rowsAbove, options)
  }

  getBufferTailLines(limit: number): string[] {
    return readHeadlessTerminalLines(this.terminal, limit)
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
    this.restoredOscLinks = links?.slice() ?? []
  }

  clearScrollback(): void {
    this.restoredOscLinks = []
    this.terminal.clear()
  }

  dispose(): void {
    this.disposed = true
    this.terminal.dispose()
  }
}
