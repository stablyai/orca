// Guards PR #56598: the durable-history fold behind every reveal of a background terminal replayed
// checkpoint + log, serialized all 5,000 rows, then parsed that serialization again in a second
// emulator just to append the daemon queue.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { foldDurableHistorySnapshot } from './daemon-durable-history-snapshot'
import {
  FOLD_LOG_SEQ,
  numberedLines,
  writeDurableHistoryFoldSession,
  type DurableHistoryFoldSession
} from './daemon-durable-history-fold.test-fixture'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { HistoryReader } from '../../history/restoration/history-reader'
import { DAEMON_HISTORY_RESIZE_MODEL } from '../../protocol/daemon-history-replay-pty'

const busy: DurableHistoryFoldSession = {
  base: numberedLines(1, 800),
  log: [{ kind: 'output', data: numberedLines(801, 1400) }],
  pending: [{ kind: 'output', data: numberedLines(1401, 1800) }]
}

describe('durable history fold replay work', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'durable-history-fold-perf-'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  async function countFoldWork(
    overrides: Partial<Parameters<typeof foldDurableHistorySnapshot>[0]> = {}
  ): Promise<{ emulators: number; fullSerializations: number; rebased: boolean }> {
    const liveSnapshot = writeDurableHistoryFoldSession(dir, 'busy', busy)
    const { HeadlessEmulator } = await loadHeadlessEmulator()
    // Every replay emulator is disposed exactly once.
    const disposals = vi.spyOn(HeadlessEmulator.prototype, 'dispose')
    const serializations = vi.spyOn(HeadlessEmulator.prototype, 'getSnapshot')
    const folded = await foldDurableHistorySnapshot({
      historyReader: new HistoryReader(dir),
      sessionId: 'busy',
      liveSnapshot,
      pendingRecords: busy.pending,
      isFirstTake: false,
      requiredPreviousPendingOutputSeq: FOLD_LOG_SEQ,
      ...overrides
    })
    return {
      emulators: disposals.mock.calls.length,
      fullSerializations: serializations.mock.calls.length,
      rebased: folded.scrollbackLines > liveSnapshot.scrollbackLines
    }
  }

  it('replays log and queued output through one emulator without serializing it whole', async () => {
    expect(await countFoldWork()).toEqual({ emulators: 1, fullSerializations: 0, rebased: true })
  })

  it.each([
    ['the first take after a cold restore', { isFirstTake: true }],
    ['a log recorded under another resize model', { resizeModel: DAEMON_HISTORY_RESIZE_MODEL }]
  ])('still replays the serialized base for %s', async (_name, overrides) => {
    expect(await countFoldWork(overrides)).toEqual({
      emulators: 2,
      fullSerializations: 1,
      rebased: true
    })
  })

  it('keeps the disk checkpoint for an idle fold without a second replay', async () => {
    expect(await countFoldWork({ pendingRecords: [] })).toMatchObject({
      emulators: 1,
      fullSerializations: 1
    })
  })

  it('skips full serialization when continuity seq does not match', async () => {
    expect(await countFoldWork({ requiredPreviousPendingOutputSeq: FOLD_LOG_SEQ + 1 })).toEqual({
      emulators: 1,
      fullSerializations: 0,
      rebased: false
    })
  })
})
