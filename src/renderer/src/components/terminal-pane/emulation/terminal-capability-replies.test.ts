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
import { stub8x16PixelCell } from '../pty-connection/test-fixtures/pty-connection-test-pixel-cell'

const writeToTerminal = (terminal: Terminal, data: string): Promise<void> =>
  new Promise((resolve) => terminal.write(data, resolve))

const installReplyCollector = (
  terminal: Terminal,
  opts: { isReplaying?: () => boolean; isMode2031Subscribed?: () => boolean } = {}
): string[] => {
  const replies: string[] = []
  installTerminalCapabilityReplyHandlers({
    terminal,
    parser: terminal.parser,
    sendInput: (reply) => void replies.push(reply),
    isReplaying: opts.isReplaying ?? (() => false),
    ...(opts.isMode2031Subscribed ? { isMode2031Subscribed: opts.isMode2031Subscribed } : {})
  })
  return replies
}

const createPixelTerminal = (): Terminal => {
  const terminal = new Terminal({
    cols: 80,
    rows: 24,
    allowProposedApi: true,
    vtExtensions: PANE_TERMINAL_VT_EXTENSIONS,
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

  it('answers DECRQM for mode 2031 with RESET/SET instead of NOT_RECOGNIZED and keeps other modes on xterm', async () => {
    const terminal = createPixelTerminal()
    let subscribed = false
    let replaying = false
    const replies = installReplyCollector(terminal, {
      isReplaying: () => replaying,
      isMode2031Subscribed: () => subscribed
    })
    terminal.onData((reply) => void replies.push(reply))

    // Unsubscribed probe (e.g. Codex CLI startup): recognized and currently reset (2).
    await writeToTerminal(terminal, '\x1b[?2031$p')
    // Subscribed probe: recognized and currently set (1).
    subscribed = true
    await writeToTerminal(terminal, '\x1b[?2031$p')
    // Replay must stay silent and not fall through to xterm's NOT_RECOGNIZED.
    replaying = true
    await writeToTerminal(terminal, '\x1b[?2031$p')
    replaying = false
    // Unrelated private DECRQM and ANSI mode 2031 still fall through to xterm.
    await writeToTerminal(terminal, '\x1b[?2026$p\x1b[2031$p')

    expect(replies).toEqual(['\x1b[?2031;2$y', '\x1b[?2031;1$y', '\x1b[?2026;2$y', '\x1b[2031;0$y'])
    terminal.dispose()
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
