import { Terminal } from '@xterm/xterm'
import { describe, expect, it, vi } from 'vitest'
import { createDiscardedPixelSizeQueryResponder } from '../../emulation/terminal-capability-replies'
import { bindHiddenOutputRestoreChunk } from '../output-restore/hidden-output-restore-chunk'
import { bindLiveDataCallback } from './live-data-callback'
import { bindRendererOrderedSequence } from './renderer-ordered-sequence'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { stub8x16PixelCell } from '../test-fixtures/pty-connection-test-pixel-cell'

function createHiddenPaneSession() {
  const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  stub8x16PixelCell(terminal)
  const replies: string[] = []
  const writes: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hidden live path only reads the fields stubbed here.
  const session = {
    pane: { terminal },
    cacheKey: 'tab-1:leaf-1',
    deps: { isVisibleRef: { current: false } },
    transport: { getPtyId: () => 'pty-1' },
    transportStreamGeneration: 1,
    deferredReattachLiveData: null,
    mainSideEffectAuthority: true,
    agentCompletionCoordinator: { observeOutputActivity: vi.fn() },
    observeStartupDraftPasteReadiness: vi.fn(),
    resetHiddenOutputRestoreIfPtyChanged: vi.fn(),
    observeLiveMode2031Chunk: vi.fn(),
    syncHiddenRendererPtyDelivery: vi.fn(),
    metaAfterConsumingCurrentChars: (meta: unknown) => meta,
    schedulePendingStartupCommandDelivery: vi.fn(),
    restoredSnapshotBaselineSeq: null,
    rendererOrderedPtyId: null,
    rendererOrderedSeq: null,
    rendererChannelSeqPtyId: null,
    rendererChannelSeq: null,
    hiddenOutputRestorePtyId: null,
    hiddenOutputRestoreNeeded: false,
    hiddenOutputRestoreInFlight: null,
    shouldSkipHiddenRendererOutput: () => false,
    admitStreamBytes: (data: string) => data,
    writePtyOutputToXterm: (data: string) => void writes.push(data),
    respondToDiscardedPixelSizeQueries: createDiscardedPixelSizeQueryResponder(
      terminal,
      (reply) => void replies.push(reply)
    )
  } as unknown as ConnectPanePtySession
  bindHiddenOutputRestoreChunk(session)
  bindRendererOrderedSequence(session)
  bindLiveDataCallback(session)
  return { session, replies, writes }
}

describe('bindLiveDataCallback pixel-size queries', () => {
  it('answers 14t/16t in hidden bytes the ordered-seq filter drops before xterm', () => {
    const { session, replies, writes } = createHiddenPaneSession()
    // A snapshot replay painted the stream through seq 100.
    session.recordRendererOrderedSeq({ seq: 100 })

    session.dataCallback('\x1b[14t', { seq: 95 })
    session.dataCallback('\x1b[16tnew', { seq: 103 })

    expect(replies).toEqual(['\x1b[4;384;640t', '\x1b[6;16;8t'])
    expect(writes).toEqual(['new'])
  })
})
