import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { createDraftPasteReadyScanner } from '#shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import { findTerminalWaitBlockedSignal } from '../../agent-state-rules/blocked-text-layer'
import {
  createTerminalLineRing,
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../output/tail/terminal-line-ring'
import { appendNormalizedToTailBuffer } from '../output/tail/terminal-tail-buffer'
import { readFreshComposerHold } from './launched-agent-composer-readiness'
import { isQoderComposerReady } from './qoder-terminal-readiness'
import {
  detectTerminalWaitBlockedReason,
  isKnownReadyPromptBody,
  readBlockedReasonOfTail
} from './terminal-wait-detection'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'
import { ptyTuiIdleEvidence } from './tui-idle-evidence-source'
import { evaluateTuiIdle } from './tui-idle-evidence'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { buildTerminalWaitText, computeTerminalTailWaitState } from './terminal-wait-tail-state'
import { askingText, wholeWaitText } from './wait-text-questions'

const RULE = '─'.repeat(78)
const FIXED_NOW = 1_700_000_000_000
const CLASSIC_RULE = '-'.repeat(78)
const SUGGESTION =
  ' * \x1b[7mR\x1b[27m\x1b[38;2;108;112;134mun the test suite to verify the fix\x1b[39m'
const CHINESE_TRUST_MENU = '你信任此文件夹中的文件吗？\n 1. 信任文件夹\n 2. 不信任并退出'
const CHINESE_PLACEHOLDER = '输入消息或 @path/to/file'
const CHINESE_COMPOSER_BOX = ['按 ? 查看快捷键', RULE, `> ${CHINESE_PLACEHOLDER}`, RULE]
const CHINESE_TRUST_QUOTE = '说明：“你信任此文件夹中的文件吗？”可选“不信任并退出”。'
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
  it('accepts a framed suggestion after a quoted Chinese trust menu on painted and trimmed rows', async () => {
    const rows = [
      ...CHINESE_TRUST_MENU.split('\n'),
      ...qoderScreen(SUGGESTION, RULE, RULE, '按 ? 查看快捷键').slice(2)
    ]
    expect(await readiness(rows, [8, 4])).toBe(true)
    const painted = projectTerminalVisibleLines(emulator!).lines
    const paintedText = painted.join('\n')
    const trimmedText = painted
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n')
    expect(detectTerminalWaitBlockedReason(paintedText)).toBeNull()
    expect(readBlockedReasonOfTail(wholeWaitText(() => paintedText))).toBeNull()
    expect(readFreshComposerHold(paintedText, painted)).toBeNull()
    expect(detectTerminalWaitBlockedReason(trimmedText)).toBeNull()
    expect(readBlockedReasonOfTail(wholeWaitText(() => trimmedText))).toBeNull()
  })

  it.each(['* Model', '> Model'])(
    'ignores a footer outside the suggestion frame: %s',
    async (footer) => {
      const rows = [...CHINESE_TRUST_MENU.split('\n'), ...qoderScreen(SUGGESTION).slice(2), footer]
      expect.soft(await readiness(rows, [8, 4])).toBe(true)
      const painted = projectTerminalVisibleLines(emulator!).lines
      expect.soft(detectTerminalWaitBlockedReason(painted.join('\n'))).toBeNull()
      expect(
        findTerminalWaitBlockedSignal([...painted, RULE, '> draft', RULE].join('\n'), {
          wholeText: true
        })?.reason
      ).toBe('agent-trust-workspace')
    }
  )

  it('vetoes a double-wrapped Chinese trust menu even when neither sentinel phrase is intact', () => {
    const rows = [
      CHINESE_PLACEHOLDER,
      '你信任此',
      '文件夹中的文件吗？',
      '1. 信任文件夹',
      '2. 不信任并',
      '退出'
    ]
    const text = rows.join('\n')
    expect(computeTerminalTailWaitState(rows, '', '').signal).toBeNull()
    expect(findTerminalWaitBlockedSignal(text)).toBeNull()
    expect(isQoderComposerReady(rows)).toBe(false)
    expect(
      isKnownReadyPromptBody(
        askingText(() => text),
        'qoder',
        () => rows,
        true
      )
    ).toBe(false)
    expect(
      isKnownReadyPromptBody(
        askingText(() => text),
        'qoder-cn',
        () => rows,
        true
      )
    ).toBe(false)
  })
})

describe("Qoder's Chinese folder-trust detection", () => {
  const menuRows = CHINESE_TRUST_MENU.split('\n')
  const hintedMenu = `${CHINESE_TRUST_MENU}   (Esc)`.split('\n')
  const wrapped = CHINESE_TRUST_MENU.replace('你信任此文件夹', '你信任此\n文件夹').split('\n')

  it.each([
    ['hinted menu above a live box', [...hintedMenu, ...CHINESE_COMPOSER_BOX], true],
    ['hint in prose', [...menuRows.slice(0, -1), '2. 不信任并退出 (Esc) 仅供参考'], false],
    ['prose quote alone', [CHINESE_TRUST_QUOTE], false],
    [
      'prose quote above Chinese composer box',
      [CHINESE_TRUST_QUOTE, ...CHINESE_COMPOSER_BOX],
      true
    ],
    ['menu quoted above Chinese composer box', [...menuRows, ...CHINESE_COMPOSER_BOX], true],
    ['menu followed by frameless Chinese placeholder', [...menuRows, CHINESE_PLACEHOLDER], true],
    [
      'menu above English placeholder box',
      [...menuRows, RULE, '> Type your message or @path/to/file', RULE],
      true
    ],
    ['reply quoting only the question', ['请确认你信任此文件夹后继续'], false]
  ])('clears %s', (_name, rows, expectReady) => {
    const text = rows.join('\n')
    expect(readBlockedReasonOfTail(wholeWaitText(() => text))).toBeNull()
    expect(detectTerminalWaitBlockedReason(text)).toBeNull()
    if (expectReady) {
      expect(isQoderComposerReady(rows)).toBe(true)
      expect(readFreshComposerHold(text, rows)).toBeNull()
    }
  })

  const beforeExit = [CHINESE_PLACEHOLDER, ...wrapped.slice(0, -1)]
  it.each([
    ['hinted menu below Chinese box', [...CHINESE_COMPOSER_BOX, ...hintedMenu]],
    [
      'hinted menu below English box',
      [RULE, '> Type your message or @path/to/file', RULE, ...hintedMenu]
    ],
    ['live menu', menuRows],
    ['wrapped question and lone rule', [...wrapped, RULE]],
    ['wrapped question and unknown footer', [...wrapped, '请使用方向键']],
    ['composer followed by newer wrapped menu', [...CHINESE_COMPOSER_BOX, ...wrapped]],
    ['› 3) marker', [...beforeExit, '› 3) 不信任并退出']],
    ['②、 marker', [...beforeExit, '②、 不信任并退出']],
    ['* marker', [...beforeExit, '* 不信任并退出']],
    ['no marker', [...beforeExit, '不信任并退出']],
    ['wrapped exit label', CHINESE_TRUST_MENU.replace('不信任并退出', '不信任并\n退出').split('\n')]
  ])('blocks and holds launch on %s', (_name, rows) => {
    const text = rows.join('\n')
    expect(readBlockedReasonOfTail(wholeWaitText(() => text))).toBe('agent-trust-workspace')
    expect(detectTerminalWaitBlockedReason(text)).toBe('agent-trust-workspace')
    expect(isQoderComposerReady(rows)).toBe(false)
    expect(readFreshComposerHold(text, rows)).toBe('dialog')
  })

  it.each([CHINESE_PLACEHOLDER, 'Type your message or @path/to/file'])(
    'recognizes framed %s above a long footer',
    (placeholder) => {
      const footer = ['Model', 'Context', 'Cost', 'Folder', 'Mode', 'Plan']
      const rows = [...menuRows, RULE, ` >   ${placeholder}`, RULE, ...footer]
      expect(isQoderComposerReady(rows)).toBe(true)
      const reason = (lines: string[]) =>
        findTerminalWaitBlockedSignal(lines.join('\n'), { wholeText: true })?.reason
      expect(reason(rows)).toBeUndefined()
      expect(reason([...menuRows, placeholder, ...footer])).toBe('agent-trust-workspace')
      expect(reason([...rows, '> draft'])).toBe('agent-trust-workspace')
      expect(reason([...rows, ...menuRows])).toBe('agent-trust-workspace')
    }
  )

  it('tracks a wrapped CRLF menu ending in a padded box edge in either tail index', () => {
    const text = [...wrapped.slice(0, -1), ' │ 2. 不信任并退出  │  ', 'footer'].join('\r\n')
    expect(findTerminalWaitBlockedSignal(text)?.index).toBe(0)
    const { lines } = appendNormalizedToTailBuffer(
      createTerminalLineRing({ trackSentinels: true }),
      '',
      normalizeTerminalChunk(`${text}\r\n`, '').text
    )
    for (const source of [lines, text.split('\r\n')]) {
      expect(computeTerminalTailWaitState(source, '', '').signal?.reason).toBe(
        'agent-trust-workspace'
      )
    }
  })

  it('blocks a clipped-heading wrapped positive choice in tail window, tracked ring, and wholeText', () => {
    const rows = [
      '你信任此文件夹中的文件吗？',
      ...Array.from({ length: 12 }, (_, i) => `警告行 ${i + 1}`),
      ' 1. 信任文',
      '件夹',
      ' 2. 不信任并退出'
    ]
    const text = rows.join('\n')
    expect(detectTerminalWaitBlockedReason(text)).toBe('agent-trust-workspace')
    expect(findTerminalWaitBlockedSignal(text, { wholeText: true })?.reason).toBe(
      'agent-trust-workspace'
    )
    expect(readFreshComposerHold(text, rows)).toBe('dialog')

    const appended = appendNormalizedToTailBuffer(
      createTerminalLineRing({ trackSentinels: true }),
      '',
      `${text}\n`,
      null
    )
    expect(appended.partialLine).toBe('')
    expect(computeTerminalTailWaitState(appended.lines, '', () => '').signal?.reason).toBe(
      'agent-trust-workspace'
    )
  })

  it('reports the newer menu offset, ignores pairing across an earlier menu, and preserves other candidates', () => {
    const repeated = [
      ...Array.from({ length: 13 }, () => 'x'),
      ...menuRows,
      ...CHINESE_COMPOSER_BOX,
      ...menuRows
    ].join('\n')
    expect(findTerminalWaitBlockedSignal(repeated)).toEqual({
      reason: 'agent-trust-workspace',
      index: repeated.lastIndexOf('你信任此文件夹')
    })

    const loneExitAfterEarlierMenu = [...menuRows, ...CHINESE_COMPOSER_BOX, ' 2. 不信任并退出']
    expect(findTerminalWaitBlockedSignal(loneExitAfterEarlierMenu.join('\n'))).toBeNull()
    expect(isQoderComposerReady(loneExitAfterEarlierMenu)).toBe(false)

    const withPermission = [
      ...menuRows,
      ...CHINESE_COMPOSER_BOX,
      'Permission required',
      'Allow once  Reject'
    ].join('\n')
    expect(detectTerminalWaitBlockedReason(withPermission)).toBe('agent-interactive-prompt')
  })
})

function makePty(overrides: Partial<RuntimePtyWorktreeRecord> = {}): RuntimePtyWorktreeRecord {
  return {
    ptyId: 'pty',
    incarnationId: null,
    worktreeId: 'repo::/wt',
    connectionId: null,
    runtimeSessionOwned: false,
    isWsl: null,
    wslDistro: null,
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: null,
    launchCommandAgent: null,
    agentSessionOwners: [],
    foregroundAgent: null,
    connected: true,
    disconnectedAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: null,
    lastOscTitleAt: null,
    lastOscTitleEpochMs: null,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: null,
    titleUpdatedAt: null,
    lastOutputAt: FIXED_NOW - 5000,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailCutLineNumbers: [],
    tailPreview: null,
    waitBlockedAt: null,
    ...overrides
  }
}

it('clears only stale Chinese menu blocks after a caught-up Qoder repaint', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXED_NOW)
  try {
    const ready = readFileSync(join(__dirname, '../../__fixtures__/qoder-ready.txt'), 'utf8')
    const menu = `${CHINESE_TRUST_MENU.replaceAll('\n', '\r\n')}\r\n`
    const english = 'Do you trust this folder?\r\n'
    const olderBox = `${CHINESE_PLACEHOLDER}\r\n${menu}`
    const annotated = `${olderBox}\x1b[4;20H(Esc)`
    for (const [bytes, expected] of [
      [annotated, 'blocked'],
      [`\x1b[?1049h${annotated}`, 'blocked'],
      [`${olderBox}\x1b[4;1H\x1b[2K`, 'blocked'],
      [
        `${menu}\x1b[H\x1b[2JHelp says "Type your message or @path/to/file".\r\n--------\r\n> unfinished draft\r\n--------`,
        'blocked'
      ],
      [menu, 'blocked'],
      [menu.replace('你信任此文件夹', '你信任此\r\n文件夹'), 'blocked'],
      [english + ready, 'blocked'],
      [english + menu + ready, 'blocked'],
      [menu + ready, 'ready-strong'],
      [`${menu}\x1b[H\x1b[2J${ready}`, 'ready-strong'],
      [`${menu}\x1b[3A\x1b[J${ready}`, 'ready-strong']
    ] as const) {
      const term = new HeadlessEmulator({ cols: 120, rows: 40 })
      try {
        await term.write(bytes)
        const lines = projectTerminalVisibleLines(term).lines
        const norm = normalizeTerminalChunk(bytes, '')
        const { lines: ring, partialLine } = appendNormalizedToTailBuffer(
          createTerminalLineRing({ trackSentinels: true }),
          '',
          norm.text,
          null,
          norm.hasVerticalControl
        )
        const tail = buildTerminalWaitText(ring, partialLine, '')
        for (const agent of ['qoder', 'qoder-cn'] as const) {
          const pty = makePty({
            launchAgent: agent,
            tailBuffer: ring,
            tailPartialLine: partialLine
          })
          const input = ptyTuiIdleEvidence(
            {
              quiescenceMs: 3000,
              getAdoptedPtyIdleStatus: () => null,
              getPaneAgent: () => agent,
              getFirstPartyAgentStatus: () => null,
              readScreenLines: () => lines,
              readCaughtUpRuledScreen: () => ({
                lines,
                alternateScreen: bytes.startsWith('\x1b[?1049h')
              })
            },
            pty,
            () => tail
          )
          expect
            .soft(evaluateTuiIdle(input).kind, `${agent} ${JSON.stringify(bytes)}`)
            .toBe(expected)
        }
      } finally {
        term.dispose()
      }
    }
  } finally {
    vi.useRealTimers()
  }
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
