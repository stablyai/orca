import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import type { PredictiveEchoOverlayState } from '../../../../../../shared/terminal/predictive-echo/contracts'
import { PredictiveEchoEngine } from '../../../../../../shared/terminal/predictive-echo/engine'
import { createXtermGridSnapshot } from './xterm-grid-snapshot'

// Replies captured from real shells in an 80x24 pty (TERM=xterm-256color), one per key.
// bash 3.2.57: `bash --norc --noprofile -i` with PS1='user@host:~/project$ '
// zsh 5.9: `zsh -f -i` with PROMPT='user@host:~/project%# ' (PROMPT_SP draws the reverse `%` line)
// The working directory holds one entry starting with `feat`: the directory `feature`.
const ZSH_PROMPT_SP = `\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m${' '.repeat(79)}\r \r\r`
const ZSH_PROMPT = `${ZSH_PROMPT_SP}\x1b[0m\x1b[27m\x1b[24m\x1b[Juser@host:~/project% \x1b[K\x1b[?2004h`
const SHELLS = {
  bash: { prompt: 'user@host:~/project$ ', initial: '\x1b[?1034huser@host:~/project$ ' },
  zsh: { prompt: 'user@host:~/project% ', initial: ZSH_PROMPT }
} as const
type Shell = keyof typeof SHELLS
type Script = { keys: string[]; at: number[] } & Record<Shell, string[]>
type ReplayEvent = { at: number; key: string } | { at: number; reply: string }

const BACKSPACE = '\x7f'
const LEFT = '\x1b[D'
const UP = '\x1b[A'
/** Key times: `count` keys 200 ms apart, each after the echo of the one before. */
const paced = (count: number): number[] => Array.from({ length: count }, (_, i) => i * 200)
/** Key times: `count` keys held down from `from` ms, at a 33 ms key repeat. */
const held = (from: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => from + i * 33)

// `ls`, then Backspace held: two delete `ls`, the shell refuses the rest (bash rings the bell).
const HOLD_BACKSPACE: Script = {
  keys: ['l', 's', ...Array<string>(7).fill(BACKSPACE)],
  at: [0, 300, ...held(1000, 7)],
  bash: ['l', 's', '\x08\x1b[K', '\x08\x1b[K', ...Array<string>(5).fill('\x07')],
  zsh: ['l', '\x08ls', '\x08\x08l \x08', '\x08 \x08', ...Array<string>(5).fill('')]
}
// `ls`, then Left held past its start, then `x`, which the shell inserts before `ls`.
const HOLD_LEFT: Script = {
  keys: ['l', 's', LEFT, LEFT, LEFT, LEFT, 'x'],
  at: [0, 300, ...held(1000, 5)],
  bash: ['l', 's', '\x08', '\x08', '\x07', '\x07', 'xls\x08\x08'],
  zsh: ['l', '\x08ls', '\x08', '\x08', '', '', 'xls\x08\x08']
}
// HOLD_LEFT, then `y` after the echoes of both Lefts but before the echo of `x`.
const HOLD_LEFT_THEN_TYPE: Script = {
  keys: [...HOLD_LEFT.keys, 'y'],
  at: [...HOLD_LEFT.at, 1200],
  bash: [...HOLD_LEFT.bash, 'yls\x08\x08'],
  zsh: [...HOLD_LEFT.zsh, '\x08xyls\x08\x08']
}
// `git checkout feat`, Tab completes `feature/`, then `x` and three Backspaces back into `feature/`.
const TAB_COMPLETED: Script = {
  keys: [...'git checkout feat', '\t', 'x', BACKSPACE, BACKSPACE, BACKSPACE],
  at: [...paced(19), ...held(3800, 3)],
  bash: [...'git checkout feat', 'ure/', 'x', ...Array<string>(3).fill('\x08\x1b[K')],
  zsh: [
    'g',
    '\x08gi',
    ...'t checkout feat',
    'ure\x1b[1m/\x1b[0m',
    '\x08\x1b[0m/x',
    ...Array<string>(3).fill('\x08 \x08')
  ]
}
// `echo hi` runs, Up recalls it, then `x` and three Backspaces back into `echo hi`.
const UP_RECALLED: Script = {
  keys: [...'echo hi', '\r', UP, 'x', BACKSPACE, BACKSPACE, BACKSPACE],
  at: [...paced(10), ...held(2000, 3)],
  bash: [
    ...'echo hi',
    '\r\nhi\r\nuser@host:~/project$ ',
    'echo hi',
    'x',
    ...Array<string>(3).fill('\x08\x1b[K')
  ],
  zsh: [
    'e',
    '\x08ec',
    ...'ho hi',
    `\x1b[?2004l\r\r\nhi\r\n${ZSH_PROMPT}`,
    'echo hi',
    'x',
    ...Array<string>(3).fill('\x08 \x08')
  ]
}

const write = (terminal: Terminal, data: string): Promise<void> =>
  new Promise((resolve) => terminal.write(data, resolve))

/** The cursor row as the pane draws it: xterm's cells under the predicted ones, and the cursor. */
function drawnRow(terminal: Terminal, overlay: PredictiveEchoOverlayState): string {
  const buffer = terminal.buffer.active
  const row = overlay.visible ? overlay.cursorRow : buffer.cursorY
  const cells = [...buffer.getLine(buffer.baseY + row)!.translateToString(false)]
  for (const cell of overlay.visible ? overlay.cells : []) {
    cells[cell.col] = cell.char
  }
  return `${cells.join('').trimEnd()} @${overlay.visible ? overlay.cursorCol : buffer.cursorX}`
}

/**
 * Replays `script` on a link with a 150 ms echo round trip, each key at its time in `script.at`.
 * xterm parses each reply before the engine reconciles, and the expiry timer fires at its
 * deadline, as in the desktop pane controller.
 */
async function replay(shell: Shell, script: Script) {
  const { prompt, initial } = SHELLS[shell]
  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  await write(terminal, initial)
  const snapshot = createXtermGridSnapshot(terminal)
  const engine = new PredictiveEchoEngine({ mode: 'auto' })
  const events = script.keys.flatMap((key, index): ReplayEvent[] => [
    { at: script.at[index]!, key },
    { at: script.at[index]! + 150, reply: script[shell][index]! }
  ])
  events.sort((a, b) => a.at - b.at || ('reply' in a ? -1 : 1))

  const overlays: PredictiveEchoOverlayState[] = []
  const insidePrompt: string[] = []
  const screens: string[] = []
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
    const screen = drawnRow(terminal, overlay)
    if (screens.at(-1) !== screen) {
      screens.push(screen)
    }
  }
  const buffer = terminal.buffer.active
  const row = buffer
    .getLine(buffer.baseY + buffer.cursorY)!
    .translateToString(true)
    .trimEnd()
  const shownAfterLastReply = engine.getOverlayState().visible
  terminal.dispose()
  return { overlays, insidePrompt, screens, row, shownAfterLastReply }
}

describe.each(['bash', 'zsh'] as const)('predictive echo at a %s command start', (shell) => {
  const { prompt } = SHELLS[shell]
  const start = prompt.length
  const drawn = (text: string, col: number): string => `${(prompt + text).trimEnd()} @${col}`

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

  it('keeps erased text erased while Backspace waits at the command start', async () => {
    const { screens } = await replay(shell, HOLD_BACKSPACE)
    // Before: the third Backspace dropped the two still waiting for their echo, so `ls` came back
    // for a round trip, then went again as the echoes arrived.
    expect(screens).toEqual([
      drawn('', start),
      drawn('l', start + 1),
      drawn('ls', start + 2),
      drawn('l', start + 1),
      drawn('', start)
    ])
  })

  it('leaves keys typed while Left waits at the command start to their echo', async () => {
    const { screens, insidePrompt } = await replay(shell, HOLD_LEFT_THEN_TYPE)
    expect(insidePrompt).toEqual([])
    // `x` waits behind the Lefts still in flight; `y` comes after their echoes but before the echo
    // of `x`, so drawing it would put it where `x` lands. Neither is drawn before its echo.
    // Before: the cursor jumped back to the end of `ls` for a round trip after the third Left.
    expect(screens).toEqual([
      drawn('', start),
      drawn('l', start + 1),
      drawn('ls', start + 2),
      drawn('ls', start + 1),
      drawn('ls', start),
      drawn('xls', start + 1),
      drawn('xyls', start + 2)
    ])
  })

  it('still predicts Backspace into text that Tab completed', async () => {
    const { overlays, insidePrompt, row } = await replay(shell, TAB_COMPLETED)
    expect(row).toBe(`${prompt}git checkout featur`)
    const end = start + 'git checkout feature/x'.length
    // Before: the bound was where `x` was typed, so the second Backspace was not predicted.
    expect(overlays.slice(-3).map((overlay) => [overlay.visible, overlay.cursorCol])).toEqual([
      [true, end - 1],
      [true, end - 2],
      [true, end - 3]
    ])
    expect(insidePrompt).toEqual([])
  })

  it('still predicts Backspace into a command recalled with Up', async () => {
    const { overlays, insidePrompt, row } = await replay(shell, UP_RECALLED)
    expect(row).toBe(`${prompt}echo`)
    const end = start + 'echo hix'.length
    // Before: the bound was where `x` was typed, so the second Backspace was not predicted.
    expect(overlays.slice(-3).map((overlay) => [overlay.visible, overlay.cursorCol])).toEqual([
      [true, end - 1],
      [true, end - 2],
      [true, end - 3]
    ])
    expect(insidePrompt).toEqual([])
  })

  it('still predicts typing, and Backspace and Left within the typed text (control)', async () => {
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

/**
 * Synthetic steps from a `$ ` prompt after `pane.lines` line feeds (row 3 by default), each echoed
 * before the next: a key and the reply it gets, output written with no key, or `null` for a write
 * that bypasses key input (a paste).
 */
async function replayRows(
  steps: (string | null | [key: string, reply: string])[],
  pane: { rows: number; scrollback: number; lines: number } = {
    rows: 24,
    scrollback: 1000,
    lines: 3
  }
) {
  const { rows, scrollback, lines } = pane
  const terminal = new Terminal({ cols: 80, rows, scrollback, allowProposedApi: true })
  await write(terminal, `${'\r\n'.repeat(lines)}$ `)
  const snapshot = createXtermGridSnapshot(terminal)
  const engine = new PredictiveEchoEngine({ mode: 'always' })
  const frames: PredictiveEchoOverlayState[] = []
  let at = 0
  for (const step of steps) {
    at += 300
    if (step === null) {
      engine.reset()
    } else if (typeof step === 'string') {
      await write(terminal, step)
    } else {
      frames.push(engine.onUserInput({ data: step[0], now: at }, snapshot))
      await write(terminal, step[1])
      frames.push(engine.reconcile(snapshot, at + 150))
    }
  }
  terminal.dispose()
  const insidePrompt = frames.filter(
    (frame) =>
      frame.visible && [frame.cursorCol, ...frame.cells.map((cell) => cell.col)].some((c) => c < 2)
  )
  return { frames, insidePrompt }
}

describe('predictive echo after the command line moves to another row', () => {
  // A TUI composer, or a shell after background output, can draw its command line again a few rows
  // lower.
  it('still stops Backspace at the command start on the new row', async () => {
    // `a`'s echo clears row 3 and draws `$ a` on row 4. Then bash's replies: Backspace erases `a`,
    // and the next one rings the bell, so the row stays `$ `.
    const { frames, insidePrompt } = await replayRows([
      ['a', '\r\x1b[K\n$ a'],
      [BACKSPACE, '\x08\x1b[K'],
      [BACKSPACE, '\x07']
    ])
    // Control: the epoch survives the move, so Backspace within the typed text is still predicted.
    expect(frames[2]).toMatchObject({ visible: true, cursorRow: 4, cursorCol: 2 })
    // main: the refused Backspace put the predicted cursor at column 1, inside `$ `.
    expect(insidePrompt).toEqual([])
  })

  it('stops at the command start on a row the line moved to while nothing was pending', async () => {
    // A typed space is echoed; with nothing pending, the line `$  ` is drawn again on row 4; `a` is
    // typed there. Then Backspace erases `a` and the space, and the third and a Left are refused.
    const { frames, insidePrompt } = await replayRows([
      [' ', ' '],
      '\r\x1b[K\n$  ',
      ['a', 'a'],
      [BACKSPACE, '\x08\x1b[K'],
      [BACKSPACE, '\x08\x1b[K'],
      [BACKSPACE, '\x07'],
      [LEFT, '\x07']
    ])
    expect(frames[4]).toMatchObject({ visible: true, cursorRow: 4, cursorCol: 3 })
    // Before: the start was kept for row 3 only, so on row 4 the third Backspace erased the blank
    // inside `$ ` and Left moved into it.
    expect(insidePrompt).toEqual([])
  })
})

describe('predictive echo learning where the command line starts', () => {
  it('keeps the start when the next command is typed before the prompt is drawn', async () => {
    // `:` runs; `x` is typed before the echo of Enter, which arrives with the new prompt and `x`.
    // `y` confirms the new line; then Backspace erases `y` and `x`, and the shell refuses the next.
    const { frames, insidePrompt } = await replayRows([
      [':', ':'],
      ['\r', ''],
      ['x', '\r\n$ x'],
      ['y', 'y'],
      [BACKSPACE, '\x08\x1b[K'],
      [BACKSPACE, '\x08\x1b[K'],
      [BACKSPACE, '\x07']
    ])
    expect(frames[10]).toMatchObject({ visible: true, cursorRow: 4, cursorCol: 2 })
    // Learning at `x` would take the old line `$ :` as the prompt, which the new row does not show.
    expect(insidePrompt).toEqual([])
  })

  it('keeps the start when the echo of a command arrives after its Enter', async () => {
    // `ls` and Enter are typed before any echo. The echo of `ls` arrives, then `l` is typed before
    // the echo of Enter, which arrives with the new prompt and `l`. Then `s`, and Backspace.
    const { frames } = await replayRows([
      ['l', ''],
      ['s', ''],
      ['\r', ''],
      'ls',
      ['l', '\r\nnotes.txt\r\n$ l'],
      ['s', 's'],
      [BACKSPACE, '\x08\x1b[K']
    ])
    // Before: the echo of `ls` moved the cursor along the old row, so `l` learned `$ ls` as the
    // prompt, and this Backspace on the new line `$ ls` was held.
    expect(frames[10]).toMatchObject({ visible: true, cursorRow: 5, cursorCol: 3 })
  })

  it('learns the start of a new prompt on the bottom row of a full scrollback', async () => {
    // The scrollback is full, so the new line keeps the row number of the old one. `cd sub` runs
    // and the prompt becomes `~/sub $ `. Then `a`, Backspace erases it, and the shell refuses two.
    const { frames } = await replayRows(
      [
        ['c', 'c'],
        ['d', 'd'],
        ['\r', '\r\n~/sub $ '],
        ['a', 'a'],
        [BACKSPACE, '\x08\x1b[K'],
        [BACKSPACE, '\x07'],
        [BACKSPACE, '\x07']
      ],
      { rows: 5, scrollback: 3, lines: 12 }
    )
    // Learning only on a new row number would keep `$ `, which this row no longer shows, so the
    // refused Backspaces would be drawn into `~/sub $ `, at columns 7 and 6.
    const drawn = frames.slice(8).filter((frame) => frame.visible)
    expect(drawn.map((frame) => frame.cursorCol)).toEqual([8])
  })

  it('does not take text pasted at a new prompt as part of the prompt', async () => {
    // `:` runs, `echo hi` is pasted at the new prompt, then `x` confirms the line and Backspace
    // erases `x` and then the `i` of the pasted text.
    const { frames } = await replayRows([
      [':', ':'],
      ['\r', '\r\n$ '],
      null,
      'echo hi',
      ['x', 'x'],
      [BACKSPACE, '\x08\x1b[K'],
      [BACKSPACE, '\x08\x1b[K']
    ])
    // Learning at `x` would put the start after `echo hi`, so the second Backspace would not show.
    expect([frames[6], frames[8]]).toMatchObject([
      { visible: true, cursorRow: 4, cursorCol: 9 },
      { visible: true, cursorRow: 4, cursorCol: 8 }
    ])
  })
})
