import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import {
  createDiscardedPixelSizeQueryResponder,
  installTerminalCapabilityReplyHandlers,
  rescalePixelMouseReport
} from './terminal-capability-replies'
import {
  PANE_TERMINAL_VT_EXTENSIONS,
  PANE_TERMINAL_WINDOW_OPTIONS
} from '@/lib/pane-manager/pane-terminal-options'
import {
  INITIAL_MODE_2031_REPLY_SCAN_STATE,
  scanMode2031ReplyDecision
} from '../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'
import { stub8x16PixelCell } from '../pty-connection/test-fixtures/pty-connection-test-pixel-cell'

const writeToTerminal = (terminal: Terminal, data: string): Promise<void> =>
  new Promise((resolve) => terminal.write(data, resolve))

const installReplyCollector = (terminal: Terminal): string[] => {
  const replies: string[] = []
  installTerminalCapabilityReplyHandlers({
    terminal,
    parser: terminal.parser,
    sendInput: (reply) => void replies.push(reply),
    isReplaying: () => false
  })
  return replies
}

const createPixelTerminal = (): Terminal => {
  const terminal = new Terminal({
    cols: 80,
    rows: 24,
    allowProposedApi: true,
    windowOptions: PANE_TERMINAL_WINDOW_OPTIONS
  })
  stub8x16PixelCell(terminal)
  return terminal
}

describe('installTerminalCapabilityReplyHandlers', () => {
  it('answers pixel-size queries in query order alongside xterm replies', async () => {
    const terminal = createPixelTerminal()
    const replies = installReplyCollector(terminal)
    terminal.onData((reply) => void replies.push(reply))

    await writeToTerminal(terminal, '\x1b[c\x1b[14t\x1b[16t\x1b[6n\x1b[5n')

    expect(replies).toEqual([
      '\x1b[?1;2c',
      '\x1b[4;384;640t',
      '\x1b[6;16;8t',
      '\x1b[1;1R',
      '\x1b[0n'
    ])
  })

  it('answers the same pixel-size queries as the dropped-chunk scan', async () => {
    const queries = '\x1b[14;2t\x1b[16;1t\x1b[14t'
    const terminal = createPixelTerminal()
    const parsedReplies = installReplyCollector(terminal)
    await writeToTerminal(terminal, queries)
    const scannedReplies: string[] = []
    createDiscardedPixelSizeQueryResponder(
      terminal,
      (reply) => void scannedReplies.push(reply)
    )(queries)

    expect(parsedReplies).toEqual(['\x1b[4;384;640t'])
    expect(scannedReplies).toEqual(parsedReplies)
  })

  // Spec-following apps (omp) subscribe only when DECRQM reports 2031 as recognized; xterm alone answers 0.
  it('answers DECRQM 2031 once from the pane subscription and leaves other modes to xterm', async () => {
    const terminal = new Terminal({
      allowProposedApi: true,
      vtExtensions: PANE_TERMINAL_VT_EXTENSIONS
    })
    // Mirrors the pane: raw chunks update the subscription before xterm parses them.
    let scanState = INITIAL_MODE_2031_REPLY_SCAN_STATE
    let subscribed = false
    const replies: string[] = []
    installTerminalCapabilityReplyHandlers({
      terminal,
      parser: terminal.parser,
      sendInput: (reply) => void replies.push(reply),
      isReplaying: () => false,
      isMode2031Subscribed: () => subscribed
    })
    terminal.onData((reply) => void replies.push(reply))
    const writeLive = (data: string): Promise<void> => {
      const result = scanMode2031ReplyDecision(scanState, data)
      scanState = result.state
      if (result.decision !== null) {
        subscribed = result.decision === 'subscribed'
      }
      return writeToTerminal(terminal, data)
    }

    await writeLive('\x1b[?2031$p')
    await writeLive('\x1b[?2031h')
    await writeLive('\x1b[?2031$p')
    await writeLive('\x1b[?2031l')
    await writeLive('\x1b[?2031$p\x1b[?2026$p')

    expect(replies).toEqual([
      '\x1b[?2031;2$y',
      '\x1b[?2031;1$y',
      '\x1b[?2031;2$y',
      '\x1b[?2026;2$y'
    ])
  })
})

describe('rescalePixelMouseReport', () => {
  // Real xterm: the rescale reads xterm's private mouse encoding, so an upgrade that moves it fails here.
  it('lands every pixel on its drawn cell using the size the app was last told', async () => {
    const terminal = new Terminal({
      cols: 120,
      rows: 38,
      allowProposedApi: true,
      windowOptions: PANE_TERMINAL_WINDOW_OPTIONS
    })
    let screen = { width: 1234.5, height: 581 }
    const screenElement = { getBoundingClientRect: () => screen }
    Object.defineProperty(terminal, 'element', { value: { querySelector: () => screenElement } })
    await writeToTerminal(terminal, '\x1b[?1016h')
    const replies = installReplyCollector(terminal)
    await writeToTerminal(terminal, '\x1b[16t')
    expect(replies).toEqual(['\x1b[6;15;10t'])

    const misplaced = (): string[] => {
      const wrong: string[] = []
      for (let px = 0; px < Math.max(screen.width, screen.height); px++) {
        const [, x, y] = rescalePixelMouseReport(terminal, `\x1b[<0;${px};${px}M`)
          .slice(3, -1)
          .split(';')
          .map(Number)
        const drawn = [Math.floor(px / (screen.width / 120)), Math.floor(px / (screen.height / 38))]
        // The app converts with the 10 x 15 reply until it asks again.
        if (px < screen.width && Math.floor(x / 10) !== drawn[0]) {
          wrong.push(`x=${px}`)
        }
        if (px < screen.height && Math.floor(y / 15) !== drawn[1]) {
          wrong.push(`y=${px}`)
        }
      }
      return wrong
    }
    expect(misplaced()).toEqual([])
    screen = { width: 120 * 8.362, height: 38 * 18.268 }
    expect(misplaced()).toEqual([])
    expect(rescalePixelMouseReport(terminal, 'a')).toBe('a')
    terminal.dispose()
  })
})
