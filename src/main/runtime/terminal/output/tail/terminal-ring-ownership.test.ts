import { afterEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from './terminal-line-ring'
import { setTerminalLineRingAliasingModeForTest } from './terminal-ring-ownership'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import {
  applyRestoredTerminalTailSeed,
  buildRestoredTerminalTailSeed,
  type RestorableTerminalTailRecord
} from './terminal-tail-restore-seed'
import {
  appendCompletedTerminalTranscript,
  detachSharedTailRings,
  ensureOwnedTailRings
} from './terminal-tail-state'

function createEmptyRestorableRecord(): RestorableTerminalTailRecord {
  return {
    lastOutputAt: null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailPreview: ''
  }
}

describe('TerminalLineRing ownership aliasing guard', () => {
  afterEach(() => {
    setTerminalLineRingAliasingModeForTest(null)
    vi.restoreAllMocks()
  })

  it.each(['test', 'e2e', 'development'])(
    'throws on aliased writes in %s mode until detached',
    (mode) => {
      setTerminalLineRingAliasingModeForTest(mode)
      const pty = createEmptyRestorableRecord()
      const tail = appendNormalizedToTailBuffer(pty.tailBuffer, '', 'alpha\n', null, false, pty)
      const tx = appendCompletedTerminalTranscript(
        pty.tailTranscriptBuffer,
        0,
        tail.newlyCompletedLines,
        tail.newCompleteLines,
        pty
      )
      pty.tailBuffer = tail.lines
      pty.tailTranscriptBuffer = tx.lines

      const leaf = createEmptyRestorableRecord()
      leaf.tailBuffer = pty.tailBuffer
      leaf.tailTranscriptBuffer = pty.tailTranscriptBuffer

      expect(() =>
        appendNormalizedToTailBuffer(leaf.tailBuffer, '', 'beta\n', null, false, leaf)
      ).toThrow(/Aliased TerminalLineRing mutation/)
      expect(() =>
        appendCompletedTerminalTranscript(leaf.tailTranscriptBuffer, 5, ['beta'], 1, leaf)
      ).toThrow(/Aliased TerminalLineRing mutation/)

      const seed = buildRestoredTerminalTailSeed('seeded\n')!
      const ownerA = createEmptyRestorableRecord()
      const ownerB = createEmptyRestorableRecord()
      applyRestoredTerminalTailSeed(ownerA, seed, { claimOwner: true })
      expect(() => applyRestoredTerminalTailSeed(ownerB, seed, { claimOwner: true })).toThrow(
        /Aliased TerminalLineRing mutation/
      )

      detachSharedTailRings(leaf, pty)
      ensureOwnedTailRings(leaf)
      const detachedTail = appendNormalizedToTailBuffer(
        leaf.tailBuffer,
        '',
        'beta\n',
        null,
        false,
        leaf
      )
      expect(detachedTail.lines.toArray()).toEqual(['alpha', 'beta'])
      expect(pty.tailBuffer.toArray()).toEqual(['alpha'])
    }
  )

  it('detaches via clone and rate-limits diagnostic warnings in production mode', () => {
    setTerminalLineRingAliasingModeForTest('production')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const pty = createEmptyRestorableRecord()
    const ptyTail = appendNormalizedToTailBuffer(pty.tailBuffer, '', 'alpha\n', null, false, pty)
    const ptyTx = appendCompletedTerminalTranscript(
      pty.tailTranscriptBuffer,
      0,
      ptyTail.newlyCompletedLines,
      ptyTail.newCompleteLines,
      pty
    )
    pty.tailBuffer = ptyTail.lines
    pty.tailTranscriptBuffer = ptyTx.lines

    const leaf = createEmptyRestorableRecord()
    leaf.tailBuffer = pty.tailBuffer
    leaf.tailTranscriptBuffer = pty.tailTranscriptBuffer

    // Aliased tail append detaches into a new ring owned by leaf without throwing or mutating pty.
    const leafTail = appendNormalizedToTailBuffer(leaf.tailBuffer, '', 'beta\n', null, false, leaf)
    expect(leafTail.lines).not.toBe(pty.tailBuffer)
    expect(leafTail.lines.isOwnedBy(leaf)).toBe(true)
    expect(leafTail.lines.toArray()).toEqual(['alpha', 'beta'])
    expect(pty.tailBuffer.toArray()).toEqual(['alpha'])
    expect(warnSpy).toHaveBeenCalledTimes(1)

    // Subsequent aliased transcript append and seed claim also detach safely and stay rate-limited.
    const leafTx = appendCompletedTerminalTranscript(
      leaf.tailTranscriptBuffer,
      5,
      ['beta'],
      1,
      leaf
    )
    expect(leafTx.lines).not.toBe(pty.tailTranscriptBuffer)
    expect(leafTx.lines.isOwnedBy(leaf)).toBe(true)
    expect(leafTx.lines.toArray()).toEqual(['alpha', 'beta'])
    expect(pty.tailTranscriptBuffer.toArray()).toEqual(['alpha'])

    const seed = buildRestoredTerminalTailSeed('seeded\n')!
    const ownerA = createEmptyRestorableRecord()
    const ownerB = createEmptyRestorableRecord()
    applyRestoredTerminalTailSeed(ownerA, seed, { claimOwner: true })
    applyRestoredTerminalTailSeed(ownerB, seed, { claimOwner: true })
    expect(ownerB.tailBuffer).not.toBe(ownerA.tailBuffer)
    expect(ownerB.tailBuffer.isOwnedBy(ownerB)).toBe(true)
    expect(ownerB.tailBuffer.toArray()).toEqual(['seeded'])
    expect(ownerA.tailBuffer.toArray()).toEqual(['seeded'])

    // Rate limiter suppresses repeated warnings within the cooldown window.
    expect(warnSpy).toHaveBeenCalledTimes(1)
  })
})
