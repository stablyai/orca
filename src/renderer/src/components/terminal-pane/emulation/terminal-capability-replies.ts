import { registerTerminalDa1Owner } from '../../../lib/pane-manager/terminal-protocol/terminal-da1-ownership'
import type { IDisposable, IParser, Terminal } from '@xterm/xterm'
import {
  sendTerminalOscColorQueryReplies as sendTerminalOscColorQueryRepliesForColors,
  terminalOscColorQueryReplies,
  terminalOscColorQuerySlotsForBody,
  type TerminalOscColorQuerySlot
} from '../../../../../shared/terminal/protocol/queries/terminal-osc-color-reply'
import { isTerminalPixelSizeQuerySequence } from '../../../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { readTerminalMouseEncoding } from '../../../../../shared/terminal/protocol/input-modes/terminal-mouse-encoding'
import { guardParserHandler } from './terminal-parser-handler-guard'
import { parseSgrMouseReport } from '../input/pointer/terminal-pointer-input-sequences'
import { installProgramStatusQueryResponder } from '../../../../../shared/program-status/query-responder'
import { terminalThemeColorSchemeReport } from '../appearance/terminal-view-attributes-publisher'
import {
  MODE_2031,
  mode2031StatusReport
} from '../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'

export const DEFAULT_DA1_RESPONSE = '\x1b[?1;2c'

// DEC DA1 "Sixel graphics" capability code; image tools feature-detect on it.
const SIXEL_DA1_ATTRIBUTE = '4'

type CellSize = { width: number; height: number }

// Why: apps convert pixel reports with the last size they were told until they ask again.
const reportedCellSizeByTerminal = new WeakMap<
  Pick<Terminal, 'cols' | 'rows' | 'element'>,
  CellSize
>()

type TerminalCapabilityRepliesDeps = {
  terminal: Pick<Terminal, 'cols' | 'rows' | 'element' | 'options'>
  parser: Pick<IParser, 'registerCsiHandler' | 'registerOscHandler' | 'registerEscHandler'>
  sendInput: (data: string) => boolean | void
  isReplaying: () => boolean
  da1Response?: string
  // Resolved per query so a live inline-images toggle changes what the next DA1 advertises.
  sixelSupported?: () => boolean
  /** Resolve lazily because agent registration may follow handler installation; suppress jcode’s self-theming query burst before replies can land as composer text. */
  skipOscColorQueryReplies?: () => boolean
  /** False while the pane's execution host cannot read OSC 7501 (see PROGRAM_STATUS_RUNTIME_CAPABILITY). */
  answerProgramStatusQueries?: () => boolean
  /** The pane's mode-2031 subscription when the handlers install; later bytes and setMode2031Subscribed move it. */
  mode2031Subscribed?: boolean
}

export type TerminalCapabilityReplies = IDisposable & {
  replyPrimaryDeviceAttributesQuery: () => boolean
  /** Subscription facts for bytes this xterm never parses (hidden-delivery gate, PTY replacement). */
  setMode2031Subscribed: (subscribed: boolean) => void
}

// Adds Sixel to a DA1 response so DA1-detecting image tools emit Sixel; idempotent.
export function withSixelDa1Attribute(response: string): string {
  const prefix = '\x1b[?'
  if (!response.startsWith(prefix) || !response.endsWith('c')) {
    return response
  }
  const params = response.slice(prefix.length, -1).split(';').filter(Boolean)
  if (params.length === 0 || !params.every((param) => /^\d+$/.test(param))) {
    return response
  }
  if (params.includes(SIXEL_DA1_ATTRIBUTE)) {
    return response
  }
  return `${prefix}${[...params, SIXEL_DA1_ATTRIBUTE].join(';')}c`
}

function isPrimaryDeviceAttributesQuery(params: (number | number[])[]): boolean {
  return params.length === 0 || (params.length === 1 && params[0] === 0)
}

function getTerminalScreenElement(
  terminal: Pick<Terminal, 'element'>
): Pick<HTMLElement, 'getBoundingClientRect'> | null {
  if (typeof terminal.element?.querySelector !== 'function') {
    return null
  }
  return terminal.element.querySelector('.xterm-screen') ?? null
}

function measureCssCellSize(
  terminal: Pick<Terminal, 'cols' | 'rows' | 'element'>
): CellSize | null {
  if (terminal.cols <= 0 || terminal.rows <= 0) {
    return null
  }
  const rect = getTerminalScreenElement(terminal)?.getBoundingClientRect()
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) {
    return null
  }
  return { width: rect.width / terminal.cols, height: rect.height / terminal.rows }
}

function toCellPixels(cell: CellSize): CellSize {
  return {
    width: Math.max(1, Math.round(cell.width)),
    height: Math.max(1, Math.round(cell.height))
  }
}

function measureCellPixels(terminal: Pick<Terminal, 'cols' | 'rows' | 'element'>): CellSize | null {
  const cell = measureCssCellSize(terminal)
  return cell ? toCellPixels(cell) : null
}

// Keeps the cell the pixel falls in and scales only its offset inside that cell.
function toReportedCellPixel(
  pixel: number,
  cssCell: number,
  reportedCell: number,
  cells: number
): number {
  const cell = Math.min(cells - 1, Math.floor(pixel / cssCell))
  // Why multiply first: dividing first rounds 15 / 22 * 22 down to 14, moving whole-px cells.
  const offset = Math.floor(((pixel - cell * cssCell) * reportedCell) / cssCell)
  return cell * reportedCell + Math.min(reportedCell - 1, Math.max(0, offset))
}

/** Rescales an SGR-Pixels (1016) mouse report onto the whole-px cell size given to CSI 14t/16t. */
export function rescalePixelMouseReport(
  terminal: Pick<Terminal, 'cols' | 'rows' | 'element'>,
  data: string
): string {
  // Why: xterm reports unrounded CSS px but 14t/16t can only answer whole px, so clicks drift.
  if (readTerminalMouseEncoding(terminal) !== 'sgr-pixels') {
    return data
  }
  const report = parseSgrMouseReport(data)
  if (!report) {
    return data
  }
  const css = measureCssCellSize(terminal)
  if (!css) {
    return data
  }
  // Why the fallback: a remounted xterm's app was answered by the one it replaced, at this size.
  const reported = reportedCellSizeByTerminal.get(terminal) ?? toCellPixels(css)
  const x = toReportedCellPixel(report.x, css.width, reported.width, terminal.cols)
  const y = toReportedCellPixel(report.y, css.height, reported.height, terminal.rows)
  return `\x1b[<${report.button};${x};${y}${report.final}`
}

function disposeAll(disposables: IDisposable[]): void {
  for (const disposable of disposables) {
    disposable.dispose()
  }
}

export function sendTerminalOscColorQueryReplies(
  data: string,
  terminal: Pick<Terminal, 'options'>,
  sendInput: (data: string) => boolean | void
): boolean {
  return sendTerminalOscColorQueryRepliesForColors(data, terminal.options.theme ?? {}, sendInput)
}

function sendTerminalOscColorQueryRepliesForSlots(
  slots: readonly TerminalOscColorQuerySlot[],
  terminal: Pick<Terminal, 'options'>,
  sendInput: (data: string) => boolean | void
): boolean {
  const replies = terminalOscColorQueryReplies(terminal.options.theme ?? {}, slots)
  if (!replies) {
    return false
  }
  for (const reply of replies) {
    sendInput(reply)
  }
  return true
}

function replyTerminalPixelSize(
  terminal: Pick<Terminal, 'cols' | 'rows' | 'element'>,
  sendInput: (data: string) => boolean | void,
  reportsWindowPixels: boolean
): void {
  const cell = measureCellPixels(terminal)
  if (!cell) {
    return
  }
  const width = cell.width * (reportsWindowPixels ? terminal.cols : 1)
  const height = cell.height * (reportsWindowPixels ? terminal.rows : 1)
  if (sendInput(`\x1b[${reportsWindowPixels ? 4 : 6};${height};${width}t`) !== false) {
    reportedCellSizeByTerminal.set(terminal, cell)
  }
}

/** Replies to a bare CSI 14t/16t; returns false without replying for any other sequence. */
export function replyTerminalPixelSizeQuery(
  terminal: Pick<Terminal, 'cols' | 'rows' | 'element'>,
  sendInput: (data: string) => boolean | void,
  sequence: string
): boolean {
  if (!isTerminalPixelSizeQuerySequence(sequence)) {
    return false
  }
  replyTerminalPixelSize(terminal, sendInput, sequence === '\x1b[14t')
  return true
}

/** Answers 14t/16t in chunks that are dropped before xterm parses them; parsed chunks are answered in order by the CSI handler. */
export function createDiscardedPixelSizeQueryResponder(
  terminal: Pick<Terminal, 'cols' | 'rows' | 'element'>,
  sendInput: (data: string) => boolean | void
): (data: string) => void {
  let pending = ''
  return (data) => {
    const input = pending + data
    pending = input.endsWith('\x1b') || input.endsWith('\x1b[') ? input.slice(-2) : ''
    let offset = 0
    while (offset < input.length) {
      const queryIndex = input.indexOf('\x1b[', offset)
      if (queryIndex === -1) {
        break
      }
      if (
        replyTerminalPixelSizeQuery(terminal, sendInput, input.slice(queryIndex, queryIndex + 5))
      ) {
        offset = queryIndex + 5
        continue
      }
      offset = queryIndex + 2
    }
  }
}

export function installTerminalCapabilityReplyHandlers(
  deps: TerminalCapabilityRepliesDeps
): TerminalCapabilityReplies {
  const replyPrimaryDeviceAttributesQuery = (): boolean => {
    const base = deps.da1Response ?? DEFAULT_DA1_RESPONSE
    return deps.sendInput(deps.sixelSupported?.() ? withSixelDa1Attribute(base) : base) !== false
  }
  // DECRQM answers in parse order: the pane's subscription map updates when a raw chunk arrives, before earlier queries in it parse.
  let mode2031Subscribed = deps.mode2031Subscribed === true
  const trackMode2031 = (subscribed: boolean) =>
    guardParserHandler('csi-mode-2031-track', (params: (number | number[])[]) => {
      if (params.includes(MODE_2031)) {
        mode2031Subscribed = subscribed
      }
      // Fall through so xterm still applies every other mode in the sequence.
      return false
    })
  // xterm's RIS and DECSTR clear 2031 in the headless model; match so pane and model answer alike.
  const resetMode2031 = guardParserHandler('mode-2031-reset', () => {
    mode2031Subscribed = false
    return false
  })
  const disposables = [
    deps.parser.registerCsiHandler({ prefix: '?', final: 'h' }, trackMode2031(true)),
    deps.parser.registerCsiHandler({ prefix: '?', final: 'l' }, trackMode2031(false)),
    deps.parser.registerEscHandler({ final: 'c' }, resetMode2031),
    deps.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, resetMode2031),
    registerTerminalDa1Owner(deps.terminal, () =>
      deps.parser.registerCsiHandler(
        { final: 'c' },
        guardParserHandler('csi-da1', (params) => {
          if (!isPrimaryDeviceAttributesQuery(params)) {
            return false
          }
          // Never answer replayed queries into the fresh shell; that recreates stray input.
          if (!deps.isReplaying()) {
            replyPrimaryDeviceAttributesQuery()
          }
          return true
        })
      )
    ),
    // Answer CSI 14t/16t from the parser so replies keep query order; prompt widgets match replies by order.
    deps.parser.registerCsiHandler(
      { final: 't' },
      guardParserHandler('csi-pixel-size-query', (params) => {
        const isWindowPixelsQuery = params[0] === 14
        if (!isWindowPixelsQuery && params[0] !== 16) {
          return false
        }
        // Only bare 14t/16t, the set the dropped-chunk scan answers; claim the rest so xterm's report stays silent too.
        if (params.length === 1 && !deps.isReplaying()) {
          replyTerminalPixelSize(deps.terminal, deps.sendInput, isWindowPixelsQuery)
        }
        return true
      })
    ),
    // Panes disable xterm's colorSchemeQuery so mode 2031 has one owner; answer ?996n here instead.
    deps.parser.registerCsiHandler(
      { prefix: '?', final: 'n' },
      guardParserHandler('csi-color-scheme-query', (params) => {
        if (params[0] !== 996) {
          return false
        }
        if (!deps.isReplaying()) {
          deps.sendInput(terminalThemeColorSchemeReport(deps.terminal.options.theme))
        }
        return true
      })
    ),
    // xterm reports 2031 as unrecognized even though panes implement it.
    deps.parser.registerCsiHandler(
      { prefix: '?', intermediates: '$', final: 'p' },
      guardParserHandler('csi-mode-2031-status-query', (params) => {
        if (params[0] !== MODE_2031) {
          return false
        }
        if (!deps.isReplaying()) {
          deps.sendInput(mode2031StatusReport(mode2031Subscribed))
        }
        return true
      })
    ),
    deps.parser.registerOscHandler(
      10,
      guardParserHandler('osc-10-color-query', (data) => {
        const slots = terminalOscColorQuerySlotsForBody(10, data.trim())
        if (!slots) {
          return false
        }
        if (deps.isReplaying() || deps.skipOscColorQueryReplies?.() === true) {
          return true
        }
        return sendTerminalOscColorQueryRepliesForSlots(slots, deps.terminal, deps.sendInput)
      })
    ),
    deps.parser.registerOscHandler(
      11,
      guardParserHandler('osc-11-color-query', (data) => {
        const slots = terminalOscColorQuerySlotsForBody(11, data.trim())
        if (!slots) {
          return false
        }
        if (deps.isReplaying() || deps.skipOscColorQueryReplies?.() === true) {
          return true
        }
        return sendTerminalOscColorQueryRepliesForSlots(slots, deps.terminal, deps.sendInput)
      })
    ),
    installProgramStatusQueryResponder({
      parser: deps.parser,
      emitReply: deps.sendInput,
      shouldReply: () => !deps.isReplaying() && deps.answerProgramStatusQueries?.() !== false
    })
  ]

  return {
    dispose: () => disposeAll(disposables),
    replyPrimaryDeviceAttributesQuery,
    setMode2031Subscribed: (subscribed) => {
      mode2031Subscribed = subscribed
    }
  }
}
