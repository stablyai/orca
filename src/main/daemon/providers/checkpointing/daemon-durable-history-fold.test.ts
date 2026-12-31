// A fold that extends the log replay in place must commit the same checkpoint as replaying its serialization.
import { afterEach, assert, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildDurableCheckpointSnapshot,
  foldDurableHistorySnapshot
} from './daemon-durable-history-snapshot'
import {
  FOLD_COLS,
  FOLD_LOG_SEQ,
  FOLD_ROWS,
  numberedLines,
  writeDurableHistoryFoldSession,
  type DurableHistoryFoldSession
} from './daemon-durable-history-fold.test-fixture'
import { HeadlessEmulator } from '../../emulation/headless-emulator'
import { coldRestorePayloadFromInfo } from '../../history/restoration/cold-restore-payload-cache'
import { HistoryReader } from '../../history/restoration/history-reader'
import { replayTerminalSnapshot } from '../../history/restoration/terminal-checkpoint-serializer'
import { HistoryManager } from '../../history/storage/history-manager'
import { getHistorySessionDirName } from '../../history/storage/history-paths'
import { encodeLogBatch, encodeLogHeader } from '../../history/storage/terminal-history-log'
import { TerminalHistorySessionWriter } from '../../history/storage/terminal-history-session-writer'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'

const output = (data: string): PendingOutputRecord => ({ kind: 'output', data })
const wide = (text: string): string => `${text} ${'w'.repeat(150)}`
const atColumn70 = (text: string): string => `${text}\x1b[70Gx`
const styled = (text: string): string => `\x1b[1;38;5;208m${text}\x1b[0m \x1b[4mtail\x1b[24m`
const linked = (text: string): string =>
  `\x1b]8;;https://example.com/${text.slice(-4)}\x1b\\${text}\x1b]8;;\x1b\\ plain`

function session(
  decorate: (text: string) => string,
  overrides: Partial<DurableHistoryFoldSession> = {}
): DurableHistoryFoldSession {
  return {
    base: numberedLines(1, 800, decorate),
    log: [output(numberedLines(801, 1400, decorate))],
    pending: [output(numberedLines(1401, 1800, decorate))],
    ...overrides
  }
}

const sessions: Record<string, DurableHistoryFoldSession> = {
  plain: session((text) => text),
  styled: session(styled),
  wrapped: session(wide),
  'OSC 8 links': session(linked),
  'resize records': session(wide, {
    log: [
      output(numberedLines(801, 1100, wide)),
      { kind: 'resize', cols: 100, rows: 30 },
      output(numberedLines(1101, 1400, wide))
    ],
    pending: [
      output(numberedLines(1401, 1600, wide)),
      { kind: 'resize', cols: 60, rows: 20 },
      output(numberedLines(1601, 1800, wide))
    ]
  }),
  'clear in the log': session(styled, {
    log: [
      output(numberedLines(801, 1000, styled)),
      { kind: 'clear' },
      output(numberedLines(1001, 1400, styled))
    ],
    pending: [output(numberedLines(1401, 2400, styled))]
  }),
  'clear while pending': session(styled, {
    pending: [
      output(numberedLines(1401, 1450, styled)),
      { kind: 'clear' },
      output(numberedLines(1451, 2800, styled))
    ]
  }),
  'alternate screen active': session(styled, {
    pending: [
      output(numberedLines(1401, 1800, styled)),
      output('\x1b[?1049h\x1b[2J\x1b[H\x1b[7mfull screen app\x1b[0m')
    ]
  }),
  'escape split across the log boundary': session(styled, {
    log: [output(`${numberedLines(801, 1400, styled)}\x1b[38;5`)],
    pending: [output(`;208mcontinued\x1b[0m\r\n${numberedLines(1401, 1800, styled)}`)]
  })
}

describe('foldDurableHistorySnapshot', () => {
  let dir: string
  let reader: HistoryReader

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'durable-history-fold-test-'))
    reader = new HistoryReader(dir)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it.each([
    ['overwrite', 'old', '\x1b[Hnew', 1],
    ['reverse index then delete', 'old', '\x1b[H\x1bM\x1b[2;1H\x1b[M\x1b[Hnew', 1],
    ['moving a second copy over the first', 'keep', '\x1b[H\x1bM\x1b[2M', 0],
    ['moving a different link over a deleted one', 'gone', '\x1b[H\x1bM\x1b[2M', 0]
  ] as const)(
    'keeps surviving OSC 8 links after %s during checkpoint replay',
    async (_, first, update, row) => {
      writeDurableHistoryFoldSession(dir, 'links', {
        base: `${linked(first)}\r\n${linked('keep')}`,
        log: [output(update)],
        pending: []
      })
      const restored = await reader.detectColdRestore('links', { ignoreCleanEnd: true })
      expect(restored?.oscLinks).toEqual([
        { row, startCol: 0, endCol: 4, uri: 'https://example.com/keep' }
      ])
    }
  )

  it('drops a named OSC 8 link when checkpoint replay merges its ranges then overwrites them', async () => {
    const doc = (text: string): string =>
      `\x1b]8;id=doc;https://example.com/doc\x1b\\${text}\x1b]8;;\x1b\\`
    writeDurableHistoryFoldSession(dir, 'merged', {
      base: `\r\n${doc('Open')}\x1b[H\x1bM\x1b[2M\x1b[1;5H${doc('File')}`,
      log: [output('\x1b[Hplain123')],
      pending: []
    })
    const restored = await reader.detectColdRestore('merged', { ignoreCleanEnd: true })
    expect(restored?.oscLinks).toEqual([])
  })

  it.each([
    [
      'half a wide character',
      '\r\n漢字\r\x1b]8;;https://example.com/doc\x07abc\x1b]8;;\x07\x1b[H\x1bM\x1b[2M'
    ],
    [
      'a split label after an unjoined emoji pair',
      '\r\n👩\u200d\x1b[2;3H💻漢\x1b[2;5H\x1b]8;;https://example.com/doc\x07a\x1b[2;7Hb\x1b]8;;\x07tail\x1b[H\x1bM\x1b[2M'
    ],
    [
      'an inverse blank after a joiner',
      '\r\n\x1b[7mx\u200d\x1b[2;2H漢\x1b[2;3Hb\x1b[m\x1b]8;;https://example.com/doc\x07ab\x1b]8;;\x07 tail\x1b[H\x1bM\x1b[2M'
    ],
    [
      'a wide character split by an insertion',
      '\r\n\x1b]8;;https://example.com/doc\x07漢\x1b]8;;\x07 \x1b]8;;https://example.com/other\x07ok\x1b]8;;\x07tail\x1b[2;2H\x1b[@\x1b[H\x1bM\x1b[2M'
    ],
    [
      'a blank at the pending wrap',
      `\x1b[3;79H漢\x1b[3;79H\x1b]8;;https://example.com/doc\x07a\x1b]8;;\x07\x1b[H\x1bM\x1b[2M\x1b[H${'x'.repeat(80)}\x1b[S`
    ]
  ])('does not relink replacement text when OSC 8 covered %s', async (_, base) => {
    writeDurableHistoryFoldSession(dir, 'partial', {
      base,
      log: [output(`\x1b[H${'z'.repeat(80)}`)],
      pending: []
    })
    const restored = await reader.detectColdRestore('partial', { ignoreCleanEnd: true })
    expect(restored?.oscLinks).toEqual([])
  })

  it('does not relink replacement text when replay assigns wrap padding to the next link', async () => {
    const link = (name: string, text: string): string =>
      `\x1b]8;;https://example.com/${name}\x07${text}\x1b]8;;\x07`
    const label = link('old', `x${'漢'.repeat(40)}`)
    writeDurableHistoryFoldSession(dir, 'padding', {
      base: `\r\n${label}\x1b[3;1H${link('next', '字')}\x1b[H\x1bM\x1b[2M`,
      log: [output(`\x1b[H${'z'.repeat(80)}`)],
      pending: []
    })
    const restored = await reader.detectColdRestore('padding', { ignoreCleanEnd: true })
    expect(restored?.oscLinks).toEqual([
      { row: 1, startCol: 0, endCol: 2, uri: 'https://example.com/next' }
    ])
  })

  it.each(Object.keys(sessions))('matches the serialize-and-replay fold: %s', async (name) => {
    const { pending } = sessions[name]
    const liveSnapshot = writeDurableHistoryFoldSession(dir, name, sessions[name])

    const folded = await foldDurableHistorySnapshot({
      historyReader: reader,
      sessionId: name,
      liveSnapshot,
      pendingRecords: pending,
      isFirstTake: false,
      requiredPreviousPendingOutputSeq: FOLD_LOG_SEQ
    })
    const serialized = await buildDurableCheckpointSnapshot({
      sessionId: name,
      liveSnapshot,
      restoreInfo: await reader.detectColdRestore(name, { ignoreCleanEnd: true }),
      pendingRecords: pending,
      isFirstTake: false
    })

    expect(folded.scrollbackLines).toBeGreaterThan(liveSnapshot.scrollbackLines)
    expect(folded).toEqual(serialized)
  })

  it('restores every row once, in order, across the seam with live', async () => {
    const liveSnapshot = writeDurableHistoryFoldSession(dir, 'rows', sessions.plain)

    const folded = await foldDurableHistorySnapshot({
      historyReader: reader,
      sessionId: 'rows',
      liveSnapshot,
      pendingRecords: sessions.plain.pending,
      isFirstTake: false
    })

    const restored = await replayTerminalSnapshot(folded, { scrollbackRows: 5_000 })
    try {
      const rows = restored.getBufferTailLines(5_024).filter((row) => row.length > 0)
      expect(rows).toEqual(numberedLines(1, 1800).trimEnd().split('\r\n'))
    } finally {
      restored.dispose()
    }
  })

  it('preserves a wrapped record across the checkpoint seam after cold restore', async () => {
    // Why: the seam used to hard-break a log line that wrapped across it, so it stayed split after a resize.
    const sessionId = 'wrapped-record'
    const records = Array.from(
      { length: 600 },
      (_, i) =>
        `${JSON.stringify({
          id: i + 1,
          path: '/api/v1/customers/active/subscriptions/renewals/invoices/2026/summary',
          status: 200
        })}\r\n`
    )
    const pending = [output(`${records.slice(40).join('')}$ `)]
    const liveSnapshot = writeDurableHistoryFoldSession(dir, sessionId, {
      base: records.slice(0, 20).join(''),
      log: [output(records.slice(20, 40).join(''))],
      pending
    })
    const folded = await foldDurableHistorySnapshot({
      historyReader: reader,
      sessionId,
      liveSnapshot,
      pendingRecords: pending,
      isFirstTake: false,
      requiredPreviousPendingOutputSeq: FOLD_LOG_SEQ
    })
    const writer = new TerminalHistorySessionWriter(
      join(dir, getHistorySessionDirName(sessionId)),
      false
    )
    await writer.checkpoint(folded)
    const info = await reader.detectColdRestore(sessionId)
    const payload = info && coldRestorePayloadFromInfo(info)
    assert(payload)
    const restored = new HeadlessEmulator({ cols: FOLD_COLS, rows: FOLD_ROWS })
    try {
      restored.writeSync(payload.scrollback)
      restored.resize(140, FOLD_ROWS)
      const rows = restored.getBufferTailLines(5_024)
      expect(rows[88]).toBe(
        '{"id":89,"path":"/api/v1/customers/active/subscriptions/renewals/invoices/2026/summary","status":200}'
      )
      expect(rows).toHaveLength(601)
    } finally {
      restored.dispose()
    }
  })

  it('returns live untouched when a pending resize is unusable', async () => {
    const pending: PendingOutputRecord[] = [
      output(numberedLines(1401, 1800)),
      { kind: 'resize', cols: 1_001, rows: 24 }
    ]
    const liveSnapshot = writeDurableHistoryFoldSession(dir, 'bad-resize', {
      ...sessions.plain,
      pending: [pending[0]]
    })

    const folded = await foldDurableHistorySnapshot({
      historyReader: reader,
      sessionId: 'bad-resize',
      liveSnapshot,
      pendingRecords: pending,
      isFirstTake: false
    })

    expect(folded).toBe(liveSnapshot)
  })

  it('returns live untouched when the log does not end at the required batch', async () => {
    const liveSnapshot = writeDurableHistoryFoldSession(dir, 'gap', sessions.plain)

    const folded = await foldDurableHistorySnapshot({
      historyReader: reader,
      sessionId: 'gap',
      liveSnapshot,
      pendingRecords: sessions.plain.pending,
      isFirstTake: false,
      requiredPreviousPendingOutputSeq: FOLD_LOG_SEQ + 1
    })

    expect(folded).toBe(liveSnapshot)
  })

  it.each<[string, PendingOutputRecord[], [number, number][]]>([
    [
      'more rows than live holds',
      [output(numberedLines(1601, 3600))],
      [
        [1, 1400],
        [1601, 3600]
      ]
    ],
    [
      'a clear',
      [output(numberedLines(1601, 1700)), { kind: 'clear' }, output(numberedLines(1701, 3600))],
      [[1701, 3600]]
    ],
    [
      "the shell's own clear code",
      [output('\x1b[H\x1b[2J\x1b[3'), output(`J${numberedLines(1701, 3600)}`)],
      [[1701, 3600]]
    ],
    ['a terminal reset', [output(`\x1bc${numberedLines(1701, 3600)}`)], [[1701, 3600]]],
    [
      'a clear inside a full-screen program',
      [
        output('\x1b[?1049h\x1b[Htui'),
        { kind: 'clear' },
        output(`\x1b[?1049l${numberedLines(1601, 3600)}`)
      ],
      [
        [1, 1400],
        [1601, 3600]
      ]
    ],
    [
      'the screen of a program opened before it',
      [output(`${numberedLines(9001, 9900)}\x1b[?1049l`), output(numberedLines(1601, 3600))],
      [
        [1, 1400],
        [1601, 3600]
      ]
    ],
    [
      'the screen of a program opened before it, and few rows since',
      [output(`${numberedLines(6001, 9900)}\x1b[?1049l`), output(numberedLines(1601, 1640))],
      [[1, 1640]]
    ],
    [
      'a program left that was never open',
      [
        output(numberedLines(1601, 3500)),
        output('\x1b7\x1b[?1049l'),
        output(numberedLines(3501, 3600))
      ],
      [
        [1, 1400],
        [1601, 3600]
      ]
    ],
    [
      'a program left that was never open, in a window made wider',
      [
        output(numberedLines(1601, 2700, wide)),
        { kind: 'resize', cols: 200, rows: 24 },
        output(`\x1b7\x1b[?1049l${numberedLines(2701, 2800, wide)}`)
      ],
      [
        [1, 1400],
        // The daemon's limit cut line 2189 in half; only that one is lost.
        [1601, 2188],
        [2190, 2800]
      ]
    ],
    [
      'a program opened after a row that depends on the missing output',
      [
        output(`${numberedLines(1601, 3500)}bar\r\n${numberedLines(3501, 3522)}`),
        output('\x1b8tick\x1b[24;1H\x1b[?1049h\x1b[Htui\x1b[?1049l'),
        output(numberedLines(3523, 3600))
      ],
      [
        [1, 1400],
        [1601, 3600]
      ]
    ],
    [
      'only a height change after the window was made narrower meanwhile',
      [
        output(numberedLines(1601, 3500, atColumn70)),
        { kind: 'resize', cols: 50, rows: 30 },
        output(`\x1b7\x1b[?1049l${numberedLines(3501, 3600, atColumn70)}`)
      ],
      [
        [1, 1400],
        [1601, 3600]
      ]
    ],
    [
      'so much output after the window was made narrower meanwhile that live fits any size',
      [
        output(numberedLines(1601, 3100, atColumn70)),
        { kind: 'resize', cols: 50, rows: 30 },
        output(numberedLines(3101, 4900))
      ],
      [
        [1, 1400],
        [1601, 4900]
      ]
    ]
  ])('keeps drained output with %s when output before it is missing', async (_, pending, kept) => {
    const narrowed: PendingOutputRecord = { kind: 'resize', cols: 50, rows: 24 }
    const liveSnapshot = writeDurableHistoryFoldSession(dir, 'gap', {
      ...sessions.plain,
      pending: [
        output(numberedLines(1401, 1600)),
        ...(_.startsWith('the screen of') ? [output('\x1b[?1049h')] : []),
        ...(_.includes('depends on') ? [output('\x1b[1;10H\x1b7\x1b[24;1H')] : []),
        ...(_.includes('narrower meanwhile') ? [narrowed] : []),
        ...pending
      ]
    })

    const folded = await foldDurableHistorySnapshot({
      historyReader: reader,
      sessionId: 'gap',
      liveSnapshot,
      pendingRecords: pending,
      isFirstTake: false,
      requiredPreviousPendingOutputSeq: FOLD_LOG_SEQ + 1,
      joinsOverGap: true
    })

    const restored = await replayTerminalSnapshot(folded, { scrollbackRows: 5_000 })
    try {
      const rows = restored.getBufferTailLines(5_024).filter((row) => row.length > 0)
      const expected = kept.flatMap(([from, to]) => numberedLines(from, to).trimEnd().split('\r\n'))
      const undecorated = rows.map((row) => row.replace(/ +(w{150}|x)$/, ''))
      expect(undecorated.filter((row) => row.startsWith('line'))).toEqual(expected)
    } finally {
      restored.dispose()
    }
  })

  it('keeps the rows of a cut last record that the live screen still holds', async () => {
    const liveSnapshot = writeDurableHistoryFoldSession(dir, 'cut', sessions.plain)
    const log = join(dir, getHistorySessionDirName('cut'), 'output.log')
    truncateSync(log, statSync(log).size - 5)

    const folded = await foldDurableHistorySnapshot({
      historyReader: reader,
      sessionId: 'cut',
      liveSnapshot,
      pendingRecords: sessions.plain.pending,
      isFirstTake: false,
      requiredPreviousPendingOutputSeq: FOLD_LOG_SEQ,
      joinsOverGap: true
    })

    const restored = await replayTerminalSnapshot(folded, { scrollbackRows: 5_000 })
    try {
      const rows = restored.getBufferTailLines(5_024).filter((row) => row.length > 0)
      expect(rows).toEqual(numberedLines(1, 1800).trimEnd().split('\r\n'))
    } finally {
      restored.dispose()
    }
  })
  it('keeps the rows of an earlier shell whose only log record is cut', async () => {
    writeDurableHistoryFoldSession(dir, 'earlier', sessions.plain)
    const log = join(dir, getHistorySessionDirName('earlier'), 'output.log')
    const records: PendingOutputRecord[] = [
      output(numberedLines(801, 900)),
      { kind: 'resize', cols: FOLD_COLS, rows: FOLD_ROWS },
      output(numberedLines(901, 905))
    ]
    const bytes = Buffer.concat([encodeLogHeader(1), encodeLogBatch(1, records)])
    writeFileSync(log, bytes.subarray(0, -5))
    const live = new HeadlessEmulator({ cols: FOLD_COLS, rows: FOLD_ROWS })
    live.writeSync('new 1\r\nnew 2\r\nnew 3\r\n')

    const folded = await foldDurableHistorySnapshot({
      historyReader: reader,
      sessionId: 'earlier',
      liveSnapshot: live.getSnapshot(),
      pendingRecords: [output('new 1\r\nnew 2\r\nnew 3\r\n')],
      isFirstTake: true,
      requiredPreviousPendingOutputSeq: 0,
      joinsOverGap: true
    })
    live.dispose()

    const restored = await replayTerminalSnapshot(folded, { scrollbackRows: 5_000 })
    try {
      const rows = restored.getBufferTailLines(5_024).filter((row) => /^(line|new)/.test(row))
      const old = numberedLines(1, 900).trimEnd().split('\r\n')
      expect(rows).toEqual([...old, 'new 1', 'new 2', 'new 3'])
    } finally {
      restored.dispose()
    }
  })

  it.each<[string, string | undefined, string | undefined, 'other' | 'same']>([
    ['of another shell', 'first', 'second', 'other'],
    ['of another shell, saved before shells were recorded', undefined, 'second', 'other'],
    ['of another shell, from a daemon without shell ids', 'first', undefined, 'other'],
    ['of the same shell, saved before shells were recorded', undefined, 'first', 'same']
  ])(
    'keeps every row once when the take number continues files %s',
    async (_, savedBy, running, shell) => {
      const history = new HistoryManager(dir, { shellId: () => savedBy })
      await history.openSession('pane', { cwd: '/tmp', cols: FOLD_COLS, rows: FOLD_ROWS })
      const old = new HeadlessEmulator({ cols: FOLD_COLS, rows: FOLD_ROWS })
      old.writeSync(numberedLines(1, 300))
      await history.checkpoint('pane', old.getSnapshot(), { pendingOutputSeq: 3 })
      old.dispose()
      await history.dispose()
      const live = new HeadlessEmulator({ cols: FOLD_COLS, rows: FOLD_ROWS })
      live.writeSync(shell === 'same' ? numberedLines(1, 310) : numberedLines(301, 510))

      const folded = await foldDurableHistorySnapshot({
        historyReader: reader,
        sessionId: 'pane',
        liveSnapshot: live.getSnapshot(),
        pendingRecords: [
          output(shell === 'same' ? numberedLines(301, 310) : numberedLines(501, 510))
        ],
        isFirstTake: false,
        requiredPreviousPendingOutputSeq: 3,
        joinsOverGap: true,
        shellId: running
      })
      live.dispose()

      const restored = await replayTerminalSnapshot(folded, { scrollbackRows: 5_000 })
      try {
        const rows = restored.getBufferTailLines(5_024).filter((row) => row.startsWith('line'))
        expect(rows).toEqual(
          numberedLines(1, shell === 'same' ? 310 : 510)
            .trimEnd()
            .split('\r\n')
        )
      } finally {
        restored.dispose()
      }
    }
  )
})
