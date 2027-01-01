import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { createDraftPasteReadyScanner } from '#shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import { findTerminalWaitBlockedSignal } from '../../agent-state-rules/blocked-text-layer'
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

  it('clears an answered Chinese trust dialog when the unframed composer returns', () => {
    const dialog = ['你信任此文件夹中的文件吗？', '❯ 1. 信任文件夹', '  2. 不信任并退出']
    const answered = [...dialog, '  输入消息或 @path/to/file']
    expect(findTerminalWaitBlockedSignal(answered.join('\n'))).toBeNull()
    expect(isQoderComposerReady(answered)).toBe(true)

    const reopened = [...answered, ...dialog]
    expect(findTerminalWaitBlockedSignal(reopened.join('\n'))?.reason).toBe('agent-trust-workspace')
    expect(isQoderComposerReady(reopened)).toBe(false)
  })

  it('recognizes the active Chinese composer placeholder and vetoes an active Chinese trust menu without matching scrollback quotes', async () => {
    expect(isQoderComposerReady(['  输入消息或 @path/to/file'])).toBe(true)
    const chineseTrustRows = [
      ...qoderScreen(SUGGESTION, RULE, RULE, '按 ? 查看快捷键'),
      ' 2. 不信任并退出'
    ]
    expect(await readiness(chineseTrustRows, [7, 4])).toBe(false)

    const quotedPlaceholderWithDraft = qoderScreen(' * rm -rf build and then')
    quotedPlaceholderWithDraft[1] = '  输入消息或 @path/to/file'
    expect(await readiness(quotedPlaceholderWithDraft, [7, 25])).toBe(false)

    const quotedTrustAboveReadyComposer = qoderScreen(SUGGESTION, RULE, RULE, '按 ? 查看快捷键')
    quotedTrustAboveReadyComposer[1] = ' 2. 不信任并退出'
    expect(await readiness(quotedTrustAboveReadyComposer, [7, 4])).toBe(true)
  })
})

it.each([
  [
    'dialog',
    '你信任此文件夹中的文件吗？\n 1. 信任文件夹\n 2. 不信任并退出',
    'agent-trust-workspace'
  ],
  ['reply quoting its question', '请确认你信任此文件夹后继续', undefined]
])("reads Qoder's Chinese folder-trust %s", (_name, text, reason) => {
  expect(findTerminalWaitBlockedSignal(text)?.reason).toBe(reason)
})

describe('qoder-composer-prompt paste signal', () => {
  const pasteReady = (startup: string): boolean => {
    const scanner = createDraftPasteReadyScanner('qoder-composer-prompt')
    const shell = scanner.observe('\x1b[?2004h% qodercli\r\n')
    expect(shell).toEqual({ ready: false, armQuietTimer: false })
    return scanner.observe(`\x1b[?2004l${startup}`).ready
  }
  const capture = (name: string): string =>
    readFileSync(join(__dirname, `../../__fixtures__/${name}.txt`), 'utf8')

  it('waits for the input box, not the shell prompt that precedes it (#26487)', () => {
    const ready = capture('qoder-ready')
    const placeholder = ready.indexOf('@path/to/file')
    const hint = ready.indexOf('shortcuts')
    expect(pasteReady(ready.slice(0, hint))).toBe(false)
    expect(pasteReady(ready.slice(0, hint + 'shortcuts'.length))).toBe(true)
    expect(pasteReady(`\x1b[?2004h${ready.slice(placeholder, placeholder + 13)}`)).toBe(true)
  })

  // A paste followed by Enter would answer these menus.
  it.each(['qoder-trust-dialog', 'qoder-no-account', 'qoder-cn-startup', 'qoder-cn-signin'])(
    'holds the prompt back from %s',
    (name) => {
      expect(pasteReady(capture(name))).toBe(false)
    }
  )
})
