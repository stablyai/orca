import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { readMiniMaxCodeComposerDraft } from '#shared/terminal/input/minimax-code-composer'
import { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import { KittyPlaceholderImages } from '../../../daemon/emulation/kitty-placeholder-images'
import { PtyShellOwnershipMirror } from '../query/pty-shell-ownership-mirror'
import { evaluatePtyDeliveryHold } from '../wait/terminal-delivery-hold'
import { providerVisibleScreenHasComposerDraft } from './agent-composer-draft-reader'
import {
  agentComposerHoldsTextAtCursor,
  providerScreenHoldsUnsentText
} from './agent-composer-unsent-text'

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

describe.each([false, true])('MiniMax Code delivery hold, hidden cursor %s (#62951)', (hidden) => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: 10_000 }))
  afterEach(() => vi.useRealTimers())

  async function readHolds(body: string[], cursor: { row: number; col: number }) {
    const emulator = await paintComposer(body, cursor, hidden)
    const facts = new TerminalRunFactsRegister()
    facts.recordInput('pty-1', 'driving', 'x', 5000)
    const state = {
      emulator,
      placeholderImages: KittyPlaceholderImages.of(emulator),
      outputSequence: 0,
      writeChain: Promise.resolve(),
      ownership: new PtyShellOwnershipMirror(async () => false)
    }
    const screen = projectTerminalVisibleLines(emulator)
    return {
      live: evaluatePtyDeliveryHold({
        ptyId: 'pty-1',
        facts,
        outputAt: 6_000,
        providerReadsComposer: () => false,
        state,
        hydrationPending: false,
        agent: 'minimax-code'
      }),
      read: screen.draft,
      provider: providerVisibleScreenHasComposerDraft(screen, 'minimax-code', false, true),
      uncapped: providerScreenHoldsUnsentText(screen, 'minimax-code', false)
    }
  }

  it.each(['Ask Mcode to do anything', 'Run the tests again'])(
    'does not hold mail for the placeholder %s',
    async (text) => {
      expect(await readHolds([placeholder(text)], AT_INPUT_START)).toEqual({
        live: null,
        read: undefined,
        provider: false,
        uncapped: false
      })
    }
  )

  it.each([
    { body: [`q${caretOver(' ')}`], cursor: { row: 0, col: 6 }, text: 'q' },
    {
      body: ['line one', `line two${caretOver(' ')}`],
      cursor: { row: 1, col: 13 },
      text: 'line one\nline two'
    }
  ])('holds mail for typed text $text', async ({ body, cursor, text }) => {
    expect(await readHolds(body, cursor)).toEqual({
      live: 'draft',
      read: text,
      provider: true,
      uncapped: true
    })
  })

  it('caps the hold for an uncolored suggestion right of the cursor', async () => {
    const emulator = await paintComposer(
      [`${caretOver('R')}un the tests again`],
      AT_INPUT_START,
      hidden
    )
    expect(agentComposerHoldsTextAtCursor(emulator.getCursorLineContext(), 'minimax-code')).toBe(
      false
    )
    // Where the cursor is hidden, the projection reports only text it can prove was typed.
    expect(projectTerminalVisibleLines(emulator).draft).toBe(
      hidden ? undefined : 'Run the tests again'
    )
  })
})

it('judges the painted MiniMax Code draft an older daemon sends (#62951)', () => {
  const rule = `\n    ${'─'.repeat(94)}`
  const holds = (text: string, sendsComposerDraft = true) => {
    const draft = `${text}${rule}`
    return providerScreenHoldsUnsentText(
      { lines: [], draft, ...(sendsComposerDraft ? { composerDraft: draft } : {}) },
      'minimax-code',
      false
    )
  }
  expect(holds('Ask Mcode to do anything')).toBe(false)
  expect(holds('q')).toBe(true)
  // Without `composerDraft` typed text and a suggestion look alike, so the hold stays capped.
  expect(holds('Ask Mcode to do anything', false)).toBe(false)
  expect(holds('Run the tests again', false)).toBeNull()
})
