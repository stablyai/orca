import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import type { PredictiveEchoOverlayState } from '../../../../../../shared/terminal/predictive-echo/contracts'
import { PredictiveEchoEngine } from '../../../../../../shared/terminal/predictive-echo/engine'
import { createXtermGridSnapshot } from './xterm-grid-snapshot'

// Replies captured from real shells in an 80x24 pty (TERM=xterm-256color), one per key.
// bash 3.2.57: `bash --norc --noprofile -i` with PS1='user@host:~/project$ '
// zsh 5.9: `zsh -f -i` with PROMPT='user@host:~/project%# ' (PROMPT_SP draws the reverse `%` line)
const ZSH_PROMPT_SP = `\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m${' '.repeat(79)}\r \r\r`
const SHELLS = {
  bash: { prompt: 'user@host:~/project$ ', initial: '\x1b[?1034huser@host:~/project$ ' },
  zsh: {
    prompt: 'user@host:~/project% ',
    initial: `${ZSH_PROMPT_SP}\x1b[0m\x1b[27m\x1b[24m\x1b[Juser@host:~/project% \x1b[K\x1b[?2004h`
  }
} as const
type Shell = keyof typeof SHELLS
type Script = { keys: string[] } & Record<Shell, string[]>
type ReplayEvent = { at: number; key: string } | { at: number; reply: string }

const BACKSPACE = '\x7f'
const LEFT = '\x1b[D'
// `ls`, then Backspace held: two delete `ls`, the shell refuses the rest (bash rings the bell).
const HOLD_BACKSPACE: Script = {
  keys: ['l', 's', ...Array<string>(7).fill(BACKSPACE)],
  bash: ['l', 's', '\x08\x1b[K', '\x08\x1b[K', ...Array<string>(5).fill('\x07')],
  zsh: ['l', '\x08ls', '\x08\x08l \x08', '\x08 \x08', ...Array<string>(5).fill('')]
}
// `ls`, then Left held past its start, then `x`, which the shell inserts before `ls`.
const HOLD_LEFT: Script = {
  keys: ['l', 's', LEFT, LEFT, LEFT, LEFT, 'x'],
  bash: ['l', 's', '\x08', '\x08', '\x07', '\x07', 'xls\x08\x08'],
  zsh: ['l', '\x08ls', '\x08', '\x08', '', '', 'xls\x08\x08']
}

const write = (terminal: Terminal, data: string): Promise<void> =>
  new Promise((resolve) => terminal.write(data, resolve))

/**
 * Replays `script` on a link with a 150 ms echo round trip: the first key at 0 ms, the second at
 * 300 ms, the rest held down (33 ms key repeat). xterm parses each reply before the engine
 * reconciles, and the expiry timer fires at its deadline, as in the desktop pane controller.
 */
async function replay(shell: Shell, script: Script) {
  const { prompt, initial } = SHELLS[shell]
  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  await write(terminal, initial)
  const snapshot = createXtermGridSnapshot(terminal)
  const engine = new PredictiveEchoEngine({ mode: 'auto' })
  const events = script.keys.flatMap((key, index): ReplayEvent[] => {
    const at = index === 0 ? 0 : index === 1 ? 300 : 1000 + (index - 2) * 33
    return [
      { at, key },
      { at: at + 150, reply: script[shell][index]! }
    ]
  })
  events.sort((a, b) => a.at - b.at || ('reply' in a ? -1 : 1))

  const overlays: PredictiveEchoOverlayState[] = []
  const insidePrompt: string[] = []
  for (const event of events) {
    const deadline = engine.getNextDeadlineAt()
    if (deadline !== null && deadline <= event.at) {
      engine.expireStale(deadline, snapshot)
    }
    let overlay: PredictiveEchoOverlayState
    if ('key' in event) {
      overlay = engine.onUserInput({ data: event.key, now: event.at }, snapshot)
      overlays.push(overlay)
    } else {
      await write(terminal, event.reply)
      overlay = engine.reconcile(snapshot, event.at)
    }
    const cols = overlay.visible ? [overlay.cursorCol, ...overlay.cells.map((c) => c.col)] : []
    if (cols.some((col) => col < prompt.length)) {
      insidePrompt.push(`${event.at}ms: col ${Math.min(...cols)}`)
    }
  }
  const buffer = terminal.buffer.active
  const row = buffer
    .getLine(buffer.baseY + buffer.cursorY)!
    .translateToString(true)
    .trimEnd()
  const shownAfterLastReply = engine.getOverlayState().visible
  terminal.dispose()
  return { overlays, insidePrompt, row, shownAfterLastReply }
}

describe.each(['bash', 'zsh'] as const)('predictive echo at a %s command start', (shell) => {
  const { prompt } = SHELLS[shell]

  it('keeps the prompt on screen while Backspace is held past the command start', async () => {
    const { insidePrompt, row, shownAfterLastReply } = await replay(shell, HOLD_BACKSPACE)
    expect(row).toBe(prompt.trimEnd())
    // main: each refused Backspace erases one more prompt cell, until the expiry deadline.
    expect(insidePrompt).toEqual([])
    expect(shownAfterLastReply).toBe(false)
  })

  it('never draws the cursor or a typed key in the prompt after Left past the start', async () => {
    const { insidePrompt, row } = await replay(shell, HOLD_LEFT)
    expect(row).toBe(`${prompt}xls`)
    // main: the cursor moves into the prompt, then `x` is drawn there, pushing the prompt right.
    expect(insidePrompt).toEqual([])
  })

  it('still predicts typing, and Backspace and Left within the typed text (control)', async () => {
    const start = prompt.length
    // `l` starts a tentative epoch; predictions show once its echo confirms it.
    const typed = (await replay(shell, HOLD_BACKSPACE)).overlays.slice(0, 4)
    expect(typed.map((overlay) => overlay.visible)).toEqual([false, true, true, true])
    expect(typed[1]!.cells).toEqual([{ row: 0, col: start + 1, char: 's', kind: 'char' }])
    expect(typed.slice(2).map((overlay) => overlay.cursorCol)).toEqual([start + 1, start])
    const moved = (await replay(shell, HOLD_LEFT)).overlays.slice(2, 4)
    expect(moved.map((overlay) => [overlay.visible, overlay.cursorCol])).toEqual([
      [true, start + 1],
      [true, start]
    ])
  })
})

describe('predictive echo after the command line moves to another row', () => {
  // A synthetic redraw, not a captured reply: a TUI composer, or a shell after background output,
  // can draw its command line again a few rows lower. With the two rows above it unchanged,
  // reconcile follows the line there (up to MAX_VERTICAL_SHIFT rows away).
  it('still stops Backspace at the command start on the new row', async () => {
    const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
    await write(terminal, '\r\n\r\n\r\n$ ')
    const snapshot = createXtermGridSnapshot(terminal)
    const engine = new PredictiveEchoEngine({ mode: 'always' })
    const frames: PredictiveEchoOverlayState[] = []
    const press = async (key: string, at: number, reply: string): Promise<void> => {
      frames.push(engine.onUserInput({ data: key, now: at }, snapshot))
      await write(terminal, reply)
      frames.push(engine.reconcile(snapshot, at + 150))
    }
    // `a`'s echo clears row 3 and draws `$ a` on row 4. Then bash's replies: Backspace erases `a`,
    // and the next one rings the bell, so the row stays `$ `.
    await press('a', 0, '\r\x1b[K\n$ a')
    await press(BACKSPACE, 300, '\x08\x1b[K')
    await press(BACKSPACE, 600, '\x07')
    terminal.dispose()

    // Control: the epoch survives the move, so Backspace within the typed text is still predicted.
    expect(frames[2]).toMatchObject({ visible: true, cursorRow: 4, cursorCol: 2 })
    // Before this fix, the refused Backspace put the predicted cursor at column 1, inside `$ `.
    const insidePrompt = frames.filter(
      (frame) =>
        frame.visible &&
        [frame.cursorCol, ...frame.cells.map((cell) => cell.col)].some((c) => c < 2)
    )
    expect(insidePrompt).toEqual([])
  })
})
