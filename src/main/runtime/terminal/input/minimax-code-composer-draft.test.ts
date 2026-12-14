import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { readMiniMaxCodeComposerDraft } from '../../../../shared/terminal/input/minimax-code-composer'

// MiniMax Code 0.8 at 100 columns, as its composer paints it: indented rules, a bold `›`, the
// placeholder in its muted color with an inverse caret on its first glyph, then the status line.
const RULE = `    \x1b[38;2;90;90;90m${'─'.repeat(94)}\x1b[39m`
const PROMPT = '  \x1b[1;38;2;200;120;255m› \x1b[0m '
const muted = (text: string): string => `\x1b[38;2;173;173;173m${text}\x1b[39m`
const caretOver = (glyph: string): string => `\x1b[7m${glyph}\x1b[0m`

async function readComposer(
  body: string[],
  cursor: { row: number; col: number },
  hiddenCursor = false
): Promise<string | null> {
  const emulator = new HeadlessEmulator({ cols: 100, rows: 30 })
  await emulator.write(
    `  answer\r\n\r\n    \x1b[2mmessage\x1b[0m\r\n${RULE}\r\n` +
      `${PROMPT}${body.join('\r\n     ')}\r\n${RULE}\r\n\r\n` +
      `  ${muted('~/workspace · MiniMax-M3')}` +
      `\x1b[${cursor.row + 5};${cursor.col + 1}H${hiddenCursor ? '\x1b[?25l' : ''}`
  )
  return readMiniMaxCodeComposerDraft(emulator.getCursorLineContext())
}

describe('MiniMax Code composer draft (#62951)', () => {
  it('reads its undimmed placeholder as empty and typed text as a draft', async () => {
    const atInputStart = { row: 0, col: 5 }
    for (const hiddenCursor of [false, true]) {
      // The stock placeholder and a prompt suggestion are painted alike.
      for (const placeholder of ['Ask Mcode to do anything', 'Run the tests again']) {
        const shown = `${caretOver(muted(placeholder[0]))}${muted(placeholder.slice(1))}`
        expect(await readComposer([shown], atInputStart, hiddenCursor)).toBe('')
      }
      // Without colors only the stock wording is known; other text at the caret after Home is typed.
      expect(
        await readComposer([`${caretOver('A')}sk Mcode to do anything`], atInputStart, hiddenCursor)
      ).toBe('')
      expect(
        await readComposer([`${caretOver('R')}un the tests again`], atInputStart, hiddenCursor)
      ).toBe('Run the tests again')
      expect(await readComposer([`q${caretOver(' ')}`], { row: 0, col: 6 }, hiddenCursor)).toBe('q')
      // A highlighted slash command is bold.
      expect(
        await readComposer(
          [`${caretOver('\x1b[1;38;2;200;120;255m/')}\x1b[1;38;2;200;120;255mreview\x1b[0m`],
          atInputStart,
          hiddenCursor
        )
      ).toBe('/review')
      expect(
        await readComposer(['line one', `line two${caretOver(' ')}`], { row: 1, col: 13 })
      ).toBe('line one\nline two')
      expect(await readComposer([caretOver(' ')], atInputStart, hiddenCursor)).toBe('')
    }
  })
})
