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

  it('refuses a caret-at-start draft when transcript prose ending in a hint sits above a rule', async () => {
    const draft = ' * \x1b[7mr\x1b[27mm -rf build and then'
    const rows = qoderScreen(draft, RULE, RULE, '')
    rows[1] = ' Qoder shows ? for shortcuts'
    rows[2] = '----------------'
    expect(await readiness(rows, [7, 4])).toBe(false)
  })

  it('refuses a caret-at-start draft when an indented hint above a rule is at a non-status row', async () => {
    const draft = ' * \x1b[7mr\x1b[27mm -rf build and then'
    const rows = qoderScreen(draft, RULE, RULE, '')
    rows[1] = `${' '.repeat(62)}? for shortcuts`
    rows[2] = '----------------'
    expect(await readiness(rows, [7, 4])).toBe(false)
  })

  it('refuses a caret-at-start draft when prose ending in a hint lands on the status row itself', async () => {
    const draft = ' * \x1b[7mr\x1b[27mm -rf build and then'
    const rows = qoderScreen(draft, RULE, RULE, '')
    rows[2] = ' Output: ? for shortcuts'
    expect(await readiness(rows, [7, 4])).toBe(false)
  })

  it('follows the status row when the mode banner wraps onto a second row', async () => {
    const wrapped = (hint: string, composer: string): string[] => {
      const rows = qoderScreen(composer, RULE, RULE, hint)
      rows.splice(5, 0, ' 2 AGENTS.md files')
      return rows
    }
    expect(await readiness(wrapped('? for shortcuts', SUGGESTION), [8, 4])).toBe(true)

    const draft = ' * \x1b[7mr\x1b[27mm -rf build and then'
    const rows = wrapped('', draft)
    rows[1] = `${' '.repeat(62)}? for shortcuts`
    expect(await readiness(rows, [8, 4])).toBe(false)
  })

  it('refuses a bannerless caret-at-start draft below a transcript hint and rule', async () => {
    const draft = ' * \x1b[7mr\x1b[27mm -rf build and then'
    const rows = [`${' '.repeat(62)}? for shortcuts`, CLASSIC_RULE, '', RULE, draft, RULE, ' Model']
    expect(await readiness(rows, [5, 4])).toBe(false)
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
