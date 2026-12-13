import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { readOmpComposerDraft } from '../../../../shared/terminal/input/omp-composer'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import {
  readRecognizedAgentComposerDraftFromContext,
  verifyDeferredPointerOnProviderScreen
} from './agent-composer-draft-reader'

// Colors and layout as OMP 18.12 and 19.5 paint them at 100 columns: none of the composer is dim.
const BORDER = '\x1b[38;2;0;180;255m'
const TEXT = '\x1b[38;2;229;229;231m'
const MUTED = '\x1b[38;2;107;114;128m'
const STATUS = ` ${MUTED}π\x1b[39m > ◒ Opus > repo ▶─1%${'─'.repeat(60)}`
const HINT_GAP = ' '.repeat(69)
const HINT = `${BORDER}⇧⇥${TEXT} \x1b[3m${MUTED}to change thinking effort\x1b[0m`
const BOX_WIDTH = 94

async function screen(rows: string[], cursor: { row: number; col: number }, hidden = false) {
  const emulator = new HeadlessEmulator({ cols: 100, rows: 30 })
  const top = 30 - rows.length - 2
  await emulator.write(
    `\x1b[H\x1b[2J${hidden ? '\x1b[?25l' : ''}\x1b[${top};1H${rows.join('\r\n')}` +
      `\x1b[${top + cursor.row};${cursor.col + 1}H`
  )
  return emulator.getCursorLineContext()
}

const band = (lines: string[]): string[] => [
  STATUS,
  ...lines.map((line, index) => `${BORDER}${index === 0 ? '╰─ ' : '   '}${TEXT}${line}\x1b[39m`)
]

const box = (lines: string[], options: { imeSafeTail?: boolean } = {}): string[] => [
  `${BORDER}╭──${STATUS}──╮`,
  ...lines.map((line, index) => {
    if (index < lines.length - 1 || options.imeSafeTail) {
      return `${BORDER}│  ${TEXT}${line.padEnd(BOX_WIDTH)}${BORDER}  │`
    }
    return `${BORDER}╰─ ${TEXT}${line.padEnd(BOX_WIDTH)}${BORDER} ─╯`
  }),
  ...(options.imeSafeTail ? [`${BORDER}╰${'─'.repeat(98)}╯`] : [])
]

describe('OMP composer draft (#64743)', () => {
  it('reads the default band composer', async () => {
    expect(readOmpComposerDraft(await screen(band(['draft']), { row: 1, col: 8 }))).toBe('draft')
    // The empty composer's hint and a predicted prompt sit right of the caret, undimmed.
    expect(
      readOmpComposerDraft(await screen(band([`${HINT_GAP}${HINT}`]), { row: 1, col: 3 }))
    ).toBe('')
    expect(
      readOmpComposerDraft(await screen(band([`${MUTED}run the tests again`]), { row: 1, col: 3 }))
    ).toBe('')
    const lines = [
      'a much longer first line that wraps past the edge of',
      'the composer',
      '',
      'line four'
    ]
    expect(readOmpComposerDraft(await screen(band(lines), { row: 4, col: 12 }))).toBe(
      'a much longer first line that wraps past the edge of\nthe composer\n\nline four'
    )
    // The caret on the second row: the rows under it are the draft's, the blank screen rows are not.
    expect(readOmpComposerDraft(await screen(band(lines), { row: 2, col: 15 }))).toBe(
      'a much longer first line that wraps past the edge of\nthe composer\n\nline four'
    )
  })

  it('reads the classic box composer', async () => {
    expect(readOmpComposerDraft(await screen(box(['draft']), { row: 1, col: 8 }))).toBe('draft')
    const hintRow = `${BORDER}╰─ ${' '.repeat(66)}${HINT}${BORDER} ─╯`
    expect(readOmpComposerDraft(await screen([box([])[0], hintRow], { row: 1, col: 3 }))).toBe('')
    const lines = ['first row of the draft', 'second row', 'last row']
    expect(readOmpComposerDraft(await screen(box(lines), { row: 2, col: 13 }))).toBe(
      'first row of the draft\nsecond row\nlast row'
    )
    expect(
      readOmpComposerDraft(await screen(box(lines, { imeSafeTail: true }), { row: 3, col: 11 }))
    ).toBe('first row of the draft\nsecond row\nlast row')
  })

  // OMP's pending compaction chip leads the editor's first row; each glyph's UTF-16 length is its
  // cell width, so string lengths place the caret.
  const shake = `\x1b[1m🫨 Shake\x1b[22m `
  const shakeCols = 3 + '🫨 Shake '.length
  const pointer = 'You have 1 orchestration message'

  it('reads an empty composer led by the pending compaction chip as empty', async () => {
    expect(readOmpComposerDraft(await screen(band([shake]), { row: 1, col: shakeCols }))).toBe('')
    const coldSpotlight = `\x1b[1m🔦 Spotlight ❄ <30k\x1b[22m `
    expect(
      readOmpComposerDraft(
        await screen(band([`${coldSpotlight}${HINT_GAP.slice(20)}${HINT}`]), {
          row: 1,
          col: 3 + '🔦 Spotlight ❄ <30k '.length
        })
      )
    ).toBe('')
    const asciiChip = 'Shake [cold] '
    expect(
      readOmpComposerDraft(
        await screen(band([`\x1b[1m${asciiChip}\x1b[22m`]), {
          row: 1,
          col: 3 + asciiChip.length
        })
      )
    ).toBe('')
    const chipBox = [box([])[0], `${BORDER}╰─ ${TEXT}${shake}${' '.repeat(85)}${BORDER} ─╯`]
    expect(readOmpComposerDraft(await screen(chipBox, { row: 1, col: shakeCols }))).toBe('')
  })

  it('matches a mail pointer behind the pending compaction chip', async () => {
    const context = await screen(band([`${shake}${pointer}`]), {
      row: 1,
      col: shakeCols + pointer.length
    })
    const draft = readRecognizedAgentComposerDraftFromContext(context, 'omp', false)
    expect(draft).toBe(pointer)
    expect(isHeldAgentPromptDraft(draft ?? undefined, pointer, 0)).toBe(true)
  })

  it('matches a staged mail pointer drawn under an empty first row', async () => {
    // The raw pointer starts and ends with a newline, so its text sits between an empty `╰─ ` row
    // and the caret's own row.
    const context = await screen(band(['', pointer, '']), { row: 3, col: 3 })
    const draft = readRecognizedAgentComposerDraftFromContext(context, 'omp', false)
    expect(draft).toBe(pointer)
    expect(isHeldAgentPromptDraft(draft ?? undefined, `\n${pointer}\n`, 0)).toBe(true)
  })

  it('reads user text behind the pending compaction chip as a draft', async () => {
    const oneRow = await screen(band([`${shake}draft`]), { row: 1, col: shakeCols + 5 })
    expect(readOmpComposerDraft(oneRow)).toBe('draft')
    // Rows under the first are indented by the chip's width, not led by it.
    const twoRows = await screen(band([`${shake}draft the user`, `${' '.repeat(9)}typed`]), {
      row: 2,
      col: 3 + 9 + 'typed'.length
    })
    expect(readOmpComposerDraft(twoRows)).toBe('draft the user\ntyped')
  })

  it('recognises no composer while OMP hides the caret or the box is not whole', async () => {
    // OMP 19 parks a hidden cursor at column 0 of its last row, not on the caret.
    expect(readOmpComposerDraft(await screen(band(['draft']), { row: 1, col: 0 }, true))).toBeNull()
    expect(
      readOmpComposerDraft(await screen(box(['draft']).slice(1), { row: 0, col: 8 }))
    ).toBeNull()
  })

  it('withholds a deferred Enter on a provider snapshot unless its draft is the pointer', () => {
    const lines = [' π > Opus > repo', `╰─ ${pointer} RACE_MARKER`]
    // The snapshot's draft comes from the standard reader, which cannot see OMP's composer.
    expect(verifyDeferredPointerOnProviderScreen({ lines }, pointer, 'omp', false)).toBe(
      'unreadable'
    )
    expect(
      verifyDeferredPointerOnProviderScreen({ lines, draft: pointer }, pointer, 'omp', false)
    ).toBe('matched')
    const first = 'You have 1 orchestration message. Run'
    const last = '`orca orchestration check --run run_1 --terminal term_1`.'
    expect(
      verifyDeferredPointerOnProviderScreen(
        {
          lines: [' π > Opus > repo', '╰─ ', `   ${first}`, `   ${last}`],
          draft: `${first}\n${last}`
        },
        `\n${first} ${last}\n`,
        'omp',
        false
      )
    ).toBe('matched')
  })
})
