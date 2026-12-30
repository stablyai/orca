import { describe, expect, it } from 'vitest'
import { Terminal } from '@xterm/xterm'
import {
  installTerminalCapabilityReplyHandlers,
  rescalePixelMouseReport
} from './terminal-capability-replies'
import { PANE_TERMINAL_WINDOW_OPTIONS } from '@/lib/pane-manager/pane-terminal-options'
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

  it('reports mode 2031 as the program left it at each query, even within one chunk', async () => {
    const terminal = createPixelTerminal()
    const replies = installReplyCollector(terminal)
    terminal.onData((reply) => void replies.push(reply))
    const query = '\x1b[?2031$p'

    await writeToTerminal(
      terminal,
      `${query}\x1b[?2031h${query}\x1b[?2031l${query}` +
        `\x1b[?25;2031h${query}\x1b[!p${query}\x1b[?2031h${query}\x1bc${query}\x1b[?1$p`
    )

    expect(replies).toEqual([
      '\x1b[?2031;2$y',
      '\x1b[?2031;1$y',
      '\x1b[?2031;2$y',
      '\x1b[?2031;1$y',
      '\x1b[?2031;2$y',
      '\x1b[?2031;1$y',
      '\x1b[?2031;2$y',
      '\x1b[?1;2$y'
    ])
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
