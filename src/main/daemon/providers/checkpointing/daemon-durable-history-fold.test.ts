// A fold that extends the log replay in place must commit the same checkpoint as replaying its serialization.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  boundSnapshot,
  buildDurableCheckpointSnapshot,
  foldDurableHistorySnapshot
} from './daemon-durable-history-snapshot'
import { HeadlessEmulator } from '../../emulation/headless-emulator'
import {
  FOLD_LOG_SEQ,
  numberedLines,
  writeDurableHistoryFoldSession,
  type DurableHistoryFoldSession
} from './daemon-durable-history-fold.test-fixture'
import { HistoryReader } from '../../history/restoration/history-reader'
import { replayTerminalSnapshot } from '../../history/restoration/terminal-checkpoint-serializer'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'

const output = (data: string): PendingOutputRecord => ({ kind: 'output', data })
const wide = (text: string): string => `${text} ${'w'.repeat(150)}`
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

  it('preserves source synchronizedOutput (true, false, or omitted) when bounding or reusing a disk checkpoint', async () => {
    const emulator = new HeadlessEmulator({ cols: 80, rows: 5, scrollback: 50 })
    try {
      await emulator.write(numberedLines(1, 20))
      const base = { ...emulator.getSnapshot(), outputSequence: 42 }
      const { synchronizedOutput: _omitted, ...unknownModes } = base.modes

      const openBounded = await boundSnapshot(
        { ...base, modes: { ...base.modes, synchronizedOutput: true } },
        2
      )
      expect(openBounded.modes.synchronizedOutput).toBe(true)
      expect(openBounded.outputSequence).toBe(42)

      const unknownBounded = await boundSnapshot({ ...base, modes: unknownModes }, 2)
      expect('synchronizedOutput' in unknownBounded.modes).toBe(false)

      const closedBounded = await boundSnapshot(
        { ...base, modes: { ...base.modes, synchronizedOutput: false } },
        2
      )
      expect(closedBounded.modes.synchronizedOutput).toBe(false)

      const reused = await buildDurableCheckpointSnapshot({
        sessionId: 'sync-mode-reuse',
        liveSnapshot: { ...base, modes: { ...base.modes, synchronizedOutput: true } },
        restoreInfo: {
          ...base,
          cwd: '/tmp',
          modes: unknownModes,
          pendingOutputSeq: 41
        },
        pendingRecords: [],
        isFirstTake: false
      })
      expect(reused.modes.synchronizedOutput).toBe(true)
      expect(reused.outputSequence).toBe(42)
    } finally {
      emulator.dispose()
    }
  })
})
