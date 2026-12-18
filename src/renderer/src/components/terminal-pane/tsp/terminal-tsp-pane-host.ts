// One pane's TSP host: answers omp's hello in parse order (before DA1) and owns the pane's TspHostSession.
import type { IDisposable, IParser, Terminal } from '@xterm/xterm'
import { TspHostSession } from '../../../../../shared/tsp/tsp-host-session'
import { isTspHelloQuery, type TspReplyEncoding } from '../../../../../shared/tsp/tsp-apc-codec'
import { guardParserHandler } from '../emulation/terminal-parser-handler-guard'
import { terminalThemeColorSchemeReport } from '../appearance/terminal-view-attributes-publisher'
import { TSP_ADVERTISED_KINDS } from './tsp-element-registry'
import { tspStripGlyphs } from './tsp-named-icon'

const TSP_FEATURES: readonly string[] = ['settle', 'scroll']
const XTERM_TSP_APC_PREFIX = 'sp;'
const DARK_COLOR_SCHEME_REPORT = '\x1b[?997;1n'
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'
// Hidden restores replay dropped bytes a beat after reveal; resync once that replay has drained.
const RESYNC_SETTLE_MS = 250
const RESYNC_MAX_WAIT_MS = 10_000

export type TerminalTspPaneHostDeps = {
  terminal: Pick<Terminal, 'cols' | 'options' | 'dimensions' | 'onResize'> & {
    parser: Pick<IParser, 'registerApcHandler' | 'registerEscHandler'>
  }
  /** Query replies (hello, blobs): the pane's immediate, owner-gated query-reply path that DA1 uses. */
  sendReply: (data: string) => boolean
  /** Host reports and interaction events: input, not query replies. */
  sendEvent: (data: string) => boolean
  /** False while another view (e.g. a phone driving this PTY) owns query replies. */
  canReply: () => boolean
  isReplaying: () => boolean
  isVisible: () => boolean
  replyEncoding: TspReplyEncoding
  /** Read per hello: turning it off or on affects only programs that start afterwards. */
  isEnabled: () => boolean
}

function isTspReply(data: string): boolean {
  return data.startsWith('\x1b_tsp;r;') || data.startsWith('\x1b]877;tsp;r;')
}

export function readTerminalTspDark(terminal: Pick<Terminal, 'options'>): boolean {
  return terminalThemeColorSchemeReport(terminal.options.theme) === DARK_COLOR_SCHEME_REPORT
}

function readTerminalCssCell(
  terminal: Pick<Terminal, 'dimensions'>
): { w: number; h: number } | undefined {
  const cell = terminal.dimensions?.css.cell
  return cell && cell.width > 0 && cell.height > 0
    ? { w: Math.round(cell.width), h: Math.round(cell.height) }
    : undefined
}

function readHour12(): boolean {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 === true
}

function reducedMotionQuery(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(REDUCED_MOTION_QUERY)
    : null
}

export class TerminalTspPaneHost {
  readonly session: TspHostSession
  private readonly handlers: IDisposable[]
  private resyncTimer: ReturnType<typeof setTimeout> | null = null
  private resyncDeadline = 0
  private lastResizeKey = ''
  private lastDark: boolean | null = null
  private lastVisible: boolean | null = null
  private disposed = false

  constructor(private readonly deps: TerminalTspPaneHostDeps) {
    const { terminal } = deps
    const session = new TspHostSession({
      write: (data: string) => (isTspReply(data) ? deps.sendReply(data) : deps.sendEvent(data)),
      kinds: TSP_ADVERTISED_KINDS,
      features: TSP_FEATURES,
      term: { name: 'orca' },
      getHelloContext: () => {
        const dark = readTerminalTspDark(terminal)
        this.lastDark = dark
        return {
          cols: terminal.cols,
          cell: readTerminalCssCell(terminal),
          dark,
          reduceMotion: reducedMotionQuery()?.matches === true,
          hour12: readHour12()
        }
      },
      replyEncoding: deps.replyEncoding
    })
    this.session = session
    const motion = reducedMotionQuery()
    const onMotionChange = (event: MediaQueryListEvent): void => session.reportMotion(event.matches)
    motion?.addEventListener('change', onMotionChange)
    this.handlers = [
      terminal.parser.registerApcHandler(
        { final: 't' },
        guardParserHandler('tsp-apc', (data) => this.handleApc(data))
      ),
      // RIS clears every surface; let xterm run its own reset too.
      terminal.parser.registerEscHandler(
        { final: 'c' },
        guardParserHandler('tsp-ris', () => {
          if (!deps.isReplaying()) {
            session.reset()
          }
          return false
        })
      ),
      terminal.onResize(() => this.reportResize()),
      { dispose: () => motion?.removeEventListener('change', onMotionChange) }
    ]
  }

  reportResize(): void {
    const cell = readTerminalCssCell(this.deps.terminal)
    const visible = this.deps.isVisible()
    const key = `${this.deps.terminal.cols}:${cell?.w}x${cell?.h}:${visible}`
    if (key === this.lastResizeKey) {
      return
    }
    this.lastResizeKey = key
    this.session.reportResize(this.deps.terminal.cols, cell, visible)
  }

  /** Called after the pane's xterm theme changes. */
  reportTheme(): void {
    const dark = readTerminalTspDark(this.deps.terminal)
    if (dark === this.lastDark) {
      return
    }
    this.lastDark = dark
    this.session.reportTheme(dark)
  }

  reportVisible(visible: boolean): void {
    if (visible === this.lastVisible) {
      return
    }
    this.lastVisible = visible
    this.session.reportVisible(visible)
  }

  /** Title to show for this pane: a TSP program (omp) puts Nerd Font glyphs in it that app fonts can't draw. */
  displayTitle(title: string): string {
    const active = this.session.getProgram() !== null || this.session.hasLiveSurface()
    return active ? tspStripGlyphs(title) : title
  }

  /** A hidden pane may have dropped frames; ask the program to re-describe its surfaces. */
  noteVisibilityResume(): void {
    this.reportResize()
    this.scheduleResync()
  }

  /** OSC 133;A: the shell is back at a prompt, so the program that spoke TSP is gone. */
  handlePromptStart(): void {
    if (!this.deps.isReplaying()) {
      this.session.reset()
    }
  }

  handlePtyExit(): void {
    this.session.reset()
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    for (const handler of this.handlers.splice(0)) {
      handler.dispose()
    }
    this.clearResyncTimer()
    this.session.dispose()
  }

  private handleApc(data: string): boolean {
    if (!data.startsWith(XTERM_TSP_APC_PREFIX)) {
      return false
    }
    // Replayed TSP is history: never answer it; recover the live state with a resync instead.
    if (this.deps.isReplaying()) {
      this.scheduleResync()
      return true
    }
    if (!this.deps.canReply()) {
      return true
    }
    // The setting gates new programs only: one already answered keeps its session until it resets.
    const session = this.session
    if (!this.deps.isEnabled()) {
      // A hello marks a new program even in a pane whose previous program never reset: drop that one's surfaces, answer nothing.
      if (isTspHelloQuery(data)) {
        session.reset()
        return true
      }
      if (session.getProgram() === null && !session.hasLiveSurface()) {
        return true
      }
    }
    return session.handleApc(data)
  }

  private scheduleResync(): void {
    if (this.resyncTimer !== null) {
      return
    }
    this.resyncDeadline = Date.now() + RESYNC_MAX_WAIT_MS
    const tick = (): void => {
      this.resyncTimer = null
      if (this.disposed || !this.session.hasLiveSurface()) {
        return
      }
      if (this.deps.isReplaying() && Date.now() < this.resyncDeadline) {
        this.resyncTimer = setTimeout(tick, RESYNC_SETTLE_MS)
        return
      }
      this.session.requestResync('orca: pane view restored')
    }
    this.resyncTimer = setTimeout(tick, RESYNC_SETTLE_MS)
  }

  private clearResyncTimer(): void {
    if (this.resyncTimer !== null) {
      clearTimeout(this.resyncTimer)
      this.resyncTimer = null
    }
  }
}
