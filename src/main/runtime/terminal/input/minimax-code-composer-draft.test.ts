import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { readMiniMaxCodeComposerDraft } from '../../../../shared/terminal/input/minimax-code-composer'
import { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import { PtyShellOwnershipMirror } from '../query/pty-shell-ownership-mirror'
import { evaluatePtyDeliveryHold } from '../wait/terminal-delivery-hold'
import { providerVisibleScreenHasComposerDraft } from './agent-composer-draft-reader'

// MiniMax Code 0.8 at 100 columns, as its composer paints it: indented rules, a bold `›`, the
// placeholder in its muted color with an inverse caret on its first glyph, then the status line.
const RULE = `    \x1b[38;2;90;90;90m${'─'.repeat(94)}\x1b[39m`
const PROMPT = '  \x1b[1;38;2;200;120;255m› \x1b[0m '
const muted = (text: string): string => `\x1b[38;2;173;173;173m${text}\x1b[39m`
const caretOver = (glyph: string): string => `\x1b[7m${glyph}\x1b[0m`
const placeholder = (text: string): string => `${caretOver(muted(text[0]))}${muted(text.slice(1))}`
const AT_INPUT_START = { row: 0, col: 5 }

async function paintComposer(
  body: string[],
  cursor: { row: number; col: number },
  hiddenCursor = false
): Promise<HeadlessEmulator> {
  const emulator = new HeadlessEmulator({ cols: 100, rows: 30 })
  await emulator.write(
    `  answer\r\n\r\n    \x1b[2mmessage\x1b[0m\r\n${RULE}\r\n` +
      `${PROMPT}${body.join('\r\n     ')}\r\n${RULE}\r\n\r\n` +
      `  ${muted('~/workspace · MiniMax-M3')}` +
      `\x1b[${cursor.row + 5};${cursor.col + 1}H${hiddenCursor ? '\x1b[?25l' : ''}`
  )
  return emulator
}

async function readComposer(
  body: string[],
  cursor: { row: number; col: number },
  hiddenCursor = false
): Promise<string | null> {
  const emulator = await paintComposer(body, cursor, hiddenCursor)
  return readMiniMaxCodeComposerDraft(emulator.getCursorLineContext())
}

describe.each([false, true])('MiniMax Code composer draft, hidden cursor %s (#62951)', (hidden) => {
  it('reads the stock placeholder and a prompt suggestion as empty', async () => {
    expect(
      await readComposer([placeholder('Ask Mcode to do anything')], AT_INPUT_START, hidden)
    ).toBe('')
    expect(await readComposer([placeholder('Run the tests again')], AT_INPUT_START, hidden)).toBe(
      ''
    )
    expect(await readComposer([caretOver(' ')], AT_INPUT_START, hidden)).toBe('')
  })

  it('knows only the stock wording without colors', async () => {
    expect(
      await readComposer([`${caretOver('A')}sk Mcode to do anything`], AT_INPUT_START, hidden)
    ).toBe('')
    // Other uncolored text at the caret after Home is typed.
    expect(
      await readComposer([`${caretOver('R')}un the tests again`], AT_INPUT_START, hidden)
    ).toBe('Run the tests again')
  })

  it('reads typed text, a bold slash command and a multi-line draft', async () => {
    expect(await readComposer([`q${caretOver(' ')}`], { row: 0, col: 6 }, hidden)).toBe('q')
    const bold = '\x1b[1;38;2;200;120;255m'
    expect(
      await readComposer([`${caretOver(`${bold}/`)}${bold}review\x1b[0m`], AT_INPUT_START, hidden)
    ).toBe('/review')
    expect(
      await readComposer(['line one', `line two${caretOver(' ')}`], { row: 1, col: 13 }, hidden)
    ).toBe('line one\nline two')
  })
})

describe('MiniMax Code delivery hold (#62951)', () => {
  async function hold(body: string[], cursor: { row: number; col: number }) {
    const emulator = await paintComposer(body, cursor)
    const facts = new TerminalRunFactsRegister()
    facts.recordInput('pty-1', 'driving', 'x', Date.now() - 5000)
    const state = {
      emulator,
      outputSequence: 0,
      writeChain: Promise.resolve(),
      ownership: new PtyShellOwnershipMirror(async () => false)
    }
    const evaluate = (agent: 'minimax-code' | 'codex') =>
      evaluatePtyDeliveryHold({ ptyId: 'pty-1', facts, state, hydrationPending: false, agent })
    // A provider snapshot carries the generic projection, which has no styles.
    const { lines, draft } = projectTerminalVisibleLines(emulator)
    return {
      minimax: evaluate('minimax-code'),
      generic: evaluate('codex'),
      provider: providerVisibleScreenHasComposerDraft({ lines, draft }, false, true, 'minimax-code')
    }
  }

  it('holds mail for typed text only, from the live model and a provider snapshot', async () => {
    expect(await hold([placeholder('Ask Mcode to do anything')], AT_INPUT_START)).toEqual({
      minimax: null,
      generic: 'draft',
      provider: false
    })
    expect(await hold([`q${caretOver(' ')}`], { row: 0, col: 6 })).toEqual({
      minimax: 'draft',
      generic: 'draft',
      provider: true
    })
  })
})
