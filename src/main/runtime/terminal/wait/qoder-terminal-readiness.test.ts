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

  it('refuses a composer holding a typed draft', async () => {
    expect(await readiness(qoderScreen(' * rm -rf build and then'), [7, 25])).toBe(false)
  })

  it('refuses a caret-at-start draft when only the transcript quotes the empty-buffer hint', async () => {
    const draft = ' * \x1b[7mr\x1b[27mm -rf build and then'
    const rows = qoderScreen(draft, RULE, RULE, '')
    rows[1] = ' Qoder shows ? for shortcuts'
    expect(await readiness(rows, [7, 4])).toBe(false)
  })

  it('refuses the trust menu even inside a framed composer', async () => {
    const rows = [...qoderScreen(SUGGESTION), " 2. No, don't trust and exit"]
    expect(await readiness(rows, [7, 4])).toBe(false)
  })
})
