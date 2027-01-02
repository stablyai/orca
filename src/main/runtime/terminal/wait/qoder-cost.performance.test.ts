import { expect, it, vi } from 'vitest'
import { COMPOSER_FRAME_LINE } from '#shared/terminal/input/terminal-composer-draft'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'
import {
  createTerminalLineRing,
  EMPTY_TRANSCRIPT_LINE_RING,
  type TerminalLineRing
} from '../output/tail/terminal-line-ring'
import { appendNormalizedToTailBuffer } from '../output/tail/terminal-tail-buffer'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  CHINESE_TRUST_CHOICE_RE,
  CHINESE_TRUST_EXIT_RE,
  isQoderComposerReady
} from './qoder-terminal-readiness'
import { computeTerminalTailWaitState } from './terminal-wait-tail-state'
import { WaitBlockedChecks } from './wait-blocked-checks'

function makePty(tailBuffer: TerminalLineRing): RuntimePtyWorktreeRecord {
  return {
    ptyId: 'p',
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
    lastOutputAt: null,
    tailBuffer,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailCutLineNumbers: [],
    tailPreview: null,
    waitBlockedAt: null
  }
}

// #102727: prose rebuilt retained history, and separators and incomplete boxes caused quadratic scans.
it.each([20, 200])('avoids history joins across %i scheduled appends', (n) => {
  for (const line of ['普通输出', '说明：“不信任并退出”。']) {
    const ring = createTerminalLineRing({ trackSentinels: true })
    const append = (text: string) => appendNormalizedToTailBuffer(ring, '', text)
    const seedRow = `${'x'.repeat(120)}\n`
    append(`${seedRow.repeat(1998)}${line}\n`)
    const pty = makePty(ring)
    const checks = new WaitBlockedChecks({
      getPty: () => pty,
      getLeaves: () => [],
      recordPermissionObservation: () => {}
    })
    checks.primeBaselineFromSeededTail('p')
    const join = Array.prototype.join
    let joins = 0
    const spy = vi.spyOn(Array.prototype, 'join').mockImplementation(function (
      this: unknown[],
      by?: string
    ) {
      if (this.length === 2000 && by === '\n') {
        joins++
      }
      return join.call(this, by)
    })
    try {
      for (let i = 1; i <= n; i++) {
        append('ok\n')
        checks.schedule('p', 'ok\n', i * 50)
      }
      expect.soft(joins).toBe(0)
      const menu = '1. 信任文\n件夹\n2. 不信任并退出\n'
      append(menu)
      checks.schedule('p', menu, (n + 1) * 50)
      expect(pty.waitBlockedAt).toBe((n + 1) * 50)
      expect(joins).toBeGreaterThan(0)
      append('输入消息或 @path/to/file\n')
      expect(computeTerminalTailWaitState(ring, '', '').signal).toBeNull()
    } finally {
      spy.mockRestore()
      checks.forget('p')
    }
  }
})

it.each([400, 4000])('bounds row padding across %i line separators', (n) => {
  for (const separator of ['\u2028', '\u2029', '\r']) {
    const line = `x${separator.repeat(n)}错不信任并退出\n`
    const norm = normalizeTerminalChunk(line, '')
    const { lines, partialLine } = appendNormalizedToTailBuffer(
      createTerminalLineRing({ trackSentinels: true }),
      '',
      norm.text,
      null,
      norm.hasVerticalControl
    )
    expect(computeTerminalTailWaitState(lines, partialLine, '').signal).toBeNull()
    for (const row of [CHINESE_TRUST_EXIT_RE, CHINESE_TRUST_CHOICE_RE]) {
      // Count padding reachable from every multiline restart, including overlapping runs.
      const prefix = row.source.slice(0, row.source.indexOf('*') + 1)
      const starts = new RegExp(`(?=(${prefix}))`, row.flags)
      let padding = 0
      for (const match of line.matchAll(starts)) {
        padding += match[1].length
      }
      expect.soft(padding).toBeLessThanOrEqual(n)
    }
  }
})

it.each([100, 1000])('bounds frame visits without copying suffixes for %i prompts', (n) => {
  const rows = [
    '> Type your message or @path/to/file',
    '你信任此文件夹',
    '2. 不信任并退出',
    ...Array<string>(n).fill('-------- extra\n> prompt').join('\n').split('\n')
  ]
  const slice = Array.prototype.slice
  let copies = 0
  const spy = vi.spyOn(Array.prototype, 'slice').mockImplementation(function (
    this: unknown[],
    start?: number,
    end?: number
  ) {
    const result = slice.call(this, start, end)
    if (end === undefined && this.length >= 2 * n) {
      copies += result.length
    }
    return result
  })
  const frames = vi.spyOn(COMPOSER_FRAME_LINE, 'test')
  try {
    expect(isQoderComposerReady(rows)).toBe(false)
    expect(copies).toBe(0)
    expect(frames.mock.calls.length).toBeLessThanOrEqual(2 * n + 6)
    expect(
      isQoderComposerReady([...rows, ' ? for shortcuts', '--------', '> suggestion', '--------'])
    ).toBe(true)
  } finally {
    frames.mockRestore()
    spy.mockRestore()
  }
})
