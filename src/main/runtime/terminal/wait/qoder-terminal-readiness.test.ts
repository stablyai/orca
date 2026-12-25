import { afterEach, describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { isQoderComposerReady } from './qoder-terminal-readiness'

const RULE = '─'.repeat(78)
const CLASSIC_RULE = '-'.repeat(78)
const SUGGESTION =
  ' * \x1b[7mR\x1b[27m\x1b[38;2;108;112;134mun the test suite to verify the fix\x1b[39m'
let emulator: HeadlessEmulator | null = null

afterEach(() => {
  emulator?.dispose()
  emulator = null
})

/** Paints rows like Qoder 1.1.102 does: cursor hidden, then parked at the 1-based `cursor` cell. */
async function readiness(rows: string[], cursor: [row: number, column: number]): Promise<boolean> {
  emulator = new HeadlessEmulator({ cols: 80, rows: 16 })
  await emulator.write(`\x1b[?25l\x1b[2J\x1b[H${rows.join('\r\n')}\x1b[${cursor[0]};${cursor[1]}H`)
  const active = emulator
  return isQoderComposerReady(projectTerminalVisibleLines(active).lines, (rowsAroundCursor) =>
    active.getCursorLineContext(rowsAroundCursor)
  )
}

function qoderScreen(
  composer: string,
  rule = RULE,
  topRule = rule,
  hint = '? for shortcuts'
): string[] {
  return [
    ' > Round 1 task',
    ' Done.',
    `${' '.repeat(62)}${hint}`,
    rule,
    ' YOLO Shift+Tab to Auto Mode                         2 AGENTS.md files',
    topRule,
    composer,
    rule,
    ' Qwen-4.0-Max Model · Extra High · 1M context'
  ]
}

describe('isQoderComposerReady', () => {
  it.each([
    ['round rules', qoderScreen(SUGGESTION)],
    ['classic rules', qoderScreen(SUGGESTION, CLASSIC_RULE)],
    ['a titled top rule', qoderScreen(SUGGESTION, RULE, `${'─'.repeat(60)} fix-tests ───`)],
    ['default mode', qoderScreen(SUGGESTION.replace('*', '>'))]
  ])(
    'accepts the empty post-turn composer whose suggestion replaced the placeholder (#53789): %s',
    async (_name, rows) => {
      expect(await readiness(rows, [7, 4])).toBe(true)
    }
  )

  it('keeps accepting the placeholder, which frameless screen-reader mode needs', async () => {
    expect(await readiness(['  > Type your message or @path/to/file'], [16, 1])).toBe(true)
  })

  it('refuses a composer holding a typed draft', async () => {
    expect(await readiness(qoderScreen(' * rm -rf build and then'), [7, 25])).toBe(false)
  })

  it('refuses a draft whose caret rests at its start, which hides the empty-buffer hint', async () => {
    const draft = ' * \x1b[7mr\x1b[27mm -rf build and then'
    expect(await readiness(qoderScreen(draft, RULE, RULE, ''), [7, 4])).toBe(false)
  })

  it('refuses a caret-at-start draft when only the transcript quotes the empty-buffer hint', async () => {
    const draft = ' * \x1b[7mr\x1b[27mm -rf build and then'
    const rows = qoderScreen(draft, RULE, RULE, '')
    rows[1] = ' Qoder shows ? for shortcuts'
    expect(await readiness(rows, [7, 4])).toBe(false)
  })

  it.each([
    ['prose above a transcript rule', ' Qoder shows ? for shortcuts', 1],
    ['an indented hint above a transcript rule', `${' '.repeat(62)}? for shortcuts`, 1],
    [
      'a status row that still shows work',
      ' Thinking... (esc to cancel, 3s)     ? for shortcuts',
      2
    ]
  ])('does not take the empty-buffer hint from %s', async (_name, hint, row) => {
    const rows = qoderScreen(' * \x1b[7mr\x1b[27mm -rf build and then', RULE, RULE, '')
    if (row === 1) {
      rows.splice(0, 2, hint, CLASSIC_RULE)
    } else {
      rows[2] = hint
    }
    expect(await readiness(rows, [7, 4])).toBe(false)
  })

  it('finds the hint above the three-row banner of a narrow terminal', async () => {
    const rows = qoderScreen(SUGGESTION)
    rows.splice(4, 1, ' YOLO Shift+Tab to Auto Mode', '', ' 2 AGENTS.md files')
    expect(await readiness(rows, [9, 4])).toBe(true)
  })

  it('finds the hint on the composer when details are hidden', async () => {
    const rows = qoderScreen(SUGGESTION)
    rows.splice(2, 3, `${' '.repeat(54)}press tab twice for more`)
    expect(await readiness(rows, [5, 4])).toBe(true)
  })

  it('accepts the Chinese empty-buffer hint that qoder-cn shows', async () => {
    expect(await readiness(qoderScreen(SUGGESTION, RULE, RULE, '按 ? 查看快捷键'), [7, 4])).toBe(
      true
    )
  })

  it('refuses shell mode', async () => {
    expect(await readiness(qoderScreen(' ! \x1b[7m \x1b[27m'), [7, 4])).toBe(false)
  })

  it('refuses a ruled box that the cursor is not in, such as a plan shown during an approval', async () => {
    const rows = [
      RULE,
      ' * Rename the helper',
      RULE,
      " Here is Qoder's plan:",
      ' 1. Yes, proceed',
      ' 2. No, keep planning'
    ]
    expect(await readiness(rows, [5, 2])).toBe(false)
  })

  it('refuses the trust menu even inside a framed composer', async () => {
    const rows = [...qoderScreen(SUGGESTION), " 2. No, don't trust and exit"]
    expect(await readiness(rows, [7, 4])).toBe(false)
  })
})
