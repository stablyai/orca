import { Terminal } from '@xterm/xterm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDiscardedPixelSizeQueryResponder,
  installTerminalCapabilityReplyHandlers
} from '../../emulation/terminal-capability-replies'
import { PANE_TERMINAL_WINDOW_OPTIONS } from '@/lib/pane-manager/pane-terminal-options'
import { bindHiddenOutputRestoreChunk } from './hidden-output-restore-chunk'
import { bindHiddenOutputRestoreDrain } from './hidden-output-restore-drain'
import { bindAbandonHiddenOutputRestore } from './hidden-output-restore-abandon'
import { bindHiddenStartupRendererQueryWrite } from '../output/hidden-startup-renderer-query-write'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'
import { stub8x16PixelCell } from '../test-fixtures/pty-connection-test-pixel-cell'

const terminals: Terminal[] = []
afterEach(() => terminals.splice(0).forEach((terminal) => terminal.dispose()))

function createRestoreSession(isReplaying: () => boolean = () => false) {
  const terminal = new Terminal({
    cols: 80,
    rows: 24,
    allowProposedApi: true,
    windowOptions: PANE_TERMINAL_WINDOW_OPTIONS
  })
  terminals.push(terminal)
  stub8x16PixelCell(terminal)
  const replies: string[] = []
  terminal.onData((data) => replies.push(data))
  const sendReply = (data: string): void => void replies.push(data)
  const capabilityReplies = installTerminalCapabilityReplyHandlers({
    terminal,
    parser: terminal.parser,
    sendInput: sendReply,
    isReplaying
  })
  const writes: string[] = []
  const write = (data: string): void => {
    writes.push(data)
    terminal.write(data)
  }
  const pendingChunks: PendingHiddenOutputRestoreChunk[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these installers only access the supplied restore, transport and output fields.
  const session = {
    pane: { terminal },
    terminalCapabilityRepliesDisposable: capabilityReplies,
    transport: { getPtyId: () => 'remote-pty' },
    transportStreamGeneration: 1,
    hiddenOutputRestorePtyId: 'remote-pty',
    hiddenOutputRestorePendingChunks: pendingChunks,
    hiddenOutputRestorePendingChars: 0,
    hiddenOutputRestorePendingOverflow: false,
    restoredSnapshotBaselinePtyId: 'remote-pty',
    restoredSnapshotBaselineSeq: 100,
    restoredSnapshotDeliveryWindowStartSeq: null,
    restoredSnapshotExpectedStartSeq: 100,
    hiddenOutputRestoreReplayingSnapshot: null,
    hiddenOutputRestoreGeneration: 0,
    setRestoredSnapshotBaseline: vi.fn(),
    clearHiddenOutputRestoreDeferredRetryTimer: vi.fn(),
    clearHiddenOutputRestoreForegroundDeadlineTimer: vi.fn(),
    canUseHiddenOutputSnapshot: () => true,
    armHiddenOutputRestoreForegroundDeadline: vi.fn(),
    writePtyOutputToXterm: write,
    admitStreamBytes: (data: string) => data,
    recordRendererOrderedSeq: vi.fn(),
    salvageRendererQueriesFromDiscardedRestoreData: vi.fn(),
    respondToDiscardedPixelSizeQueries: createDiscardedPixelSizeQueryResponder(terminal, sendReply),
    sendDesktopQueryReplyImmediate: sendReply,
    shouldAnswerPaneOscColorQueries: () => false
  } as unknown as ConnectPanePtySession
  bindHiddenOutputRestoreChunk(session)
  bindHiddenOutputRestoreDrain(session)
  bindAbandonHiddenOutputRestore(session)
  return {
    session,
    terminal,
    replies,
    writes,
    write,
    settle: () => new Promise<void>((resolve) => terminal.write(new Uint8Array(0), resolve))
  }
}

describe('snapshot-covered terminal queries', () => {
  it('answers a queued Codex exit DA1 once after preceding terminal reports', async () => {
    const { session, replies, writes, write, settle } = createRestoreSession()
    write('\x1b[?1$p')
    session.queueLiveChunkDuringRestore('old display\x1b[6n\x1b[c', { seq: 100 })
    expect(session.drainPendingLiveChunksAfterSnapshot(100)).toBe('drained')
    await settle()

    expect(replies).toEqual(['\x1b[?1;2$y', '\x1b[?1;2c'])
    expect(writes).toEqual(['\x1b[?1$p'])
    expect(session.hiddenOutputRestorePendingChunks).toHaveLength(0)
  })

  it('answers a split DA1 covered by a snapshot without repainting covered text', async () => {
    const { session, replies, writes, settle } = createRestoreSession()
    session.queueLiveChunkDuringRestore('old display\x1b[', { seq: 99 })
    session.queueLiveChunkDuringRestore('c', { seq: 100 })
    session.drainPendingLiveChunksAfterSnapshot(100)
    await settle()

    expect(replies).toEqual(['\x1b[?1;2c'])
    expect(writes).toEqual([])
  })

  it('answers a live DA1 suppressed by a completed snapshot and preserves newer display bytes', async () => {
    const { session, replies, writes, settle } = createRestoreSession()
    const result = session.reconcileChunkAgainstRestoredSnapshot('old\x1b[cnew', {
      seq: 103,
      rawLength: 9
    })
    expect(result).toEqual({ action: 'write', data: 'new', meta: { seq: 103, rawLength: 3 } })
    if (result.action === 'write') {
      session.writePtyOutputToXterm(result.data, true)
    }
    await settle()

    expect(replies).toEqual(['\x1b[?1;2c'])
    expect(writes).toEqual(['new'])
  })

  it('does not reuse a split query from another stream generation', async () => {
    const { session, replies, writes, settle } = createRestoreSession()
    session.reconcileChunkAgainstRestoredSnapshot('\x1b[', { seq: 99 })
    session.transportStreamGeneration += 1
    session.reconcileChunkAgainstRestoredSnapshot('c', { seq: 100 })
    await settle()

    expect(replies).toEqual([])
    expect(writes).toEqual([])
  })

  it('preserves a restored partial SGR while answering the covered exit query', async () => {
    const { session, terminal, replies, write, settle } = createRestoreSession()
    write('\x1b[31')
    session.queueLiveChunkDuringRestore('old\x1b[c\x1b[31', { seq: 100 })
    session.drainPendingLiveChunksAfterSnapshot(100)
    write('mRED')
    await settle()

    expect(replies).toEqual(['\x1b[?1;2c'])
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('RED')
    expect(terminal.buffer.active.getLine(0)?.getCell(0)?.getFgColor()).toBe(1)
  })

  it('does not answer the same covered DA1 again or reply after stream replacement', async () => {
    const { session, replies, settle } = createRestoreSession()
    session.reconcileChunkAgainstRestoredSnapshot('\x1b[c', { seq: 90 })
    session.reconcileChunkAgainstRestoredSnapshot('\x1b[c', { seq: 90 })
    await settle()
    expect(replies).toEqual(['\x1b[?1;2c'])

    session.reconcileChunkAgainstRestoredSnapshot('\x1b[c', { seq: 100 })
    session.transportStreamGeneration += 1
    await settle()
    expect(replies).toEqual(['\x1b[?1;2c'])
  })

  it('answers proven live DA1 even when another snapshot begins before its parse barrier', async () => {
    let replaying = false
    const { session, replies, write, settle } = createRestoreSession(() => replaying)
    session.queueLiveChunkDuringRestore('\x1b[c', { seq: 100 })
    session.drainPendingLiveChunksAfterSnapshot(100)
    replaying = true
    write('\x1b[c')
    await settle()

    expect(replies).toEqual(['\x1b[?1;2c'])
  })

  it('answers the snapshot-covered pixel-size query and leaves the uncovered one to xterm', async () => {
    const { session, replies, writes, settle } = createRestoreSession()
    session.queueLiveChunkDuringRestore('\x1b[14tnew\x1b[16t', { seq: 108 })
    session.drainPendingLiveChunksAfterSnapshot(100)
    await settle()

    expect(replies).toEqual(['\x1b[4;384;640t', '\x1b[6;16;8t'])
    expect(writes).toEqual(['new\x1b[16t'])
  })

  it('answers a covered DA1 and pixel-size burst in query order', async () => {
    const { session, replies, writes, settle } = createRestoreSession()
    session.queueLiveChunkDuringRestore('\x1b[c\x1b[14t\x1b[16t', { seq: 100 })
    session.drainPendingLiveChunksAfterSnapshot(100)
    await settle()

    expect(replies).toEqual(['\x1b[?1;2c', '\x1b[4;384;640t', '\x1b[6;16;8t'])
    expect(writes).toEqual([])
  })

  it('answers a live covered pixel-size and DA1 burst in query order', async () => {
    const { session, replies, settle } = createRestoreSession()
    session.reconcileChunkAgainstRestoredSnapshot('\x1b[16t\x1b[c\x1b[14t', { seq: 95 })
    await settle()

    expect(replies).toEqual(['\x1b[6;16;8t', '\x1b[?1;2c', '\x1b[4;384;640t'])
  })

  it('answers a pixel-size query in the covered prefix an abandoned restore drops', async () => {
    const { session, replies, writes, settle } = createRestoreSession()
    session.queueLiveChunkDuringRestore('\x1b[14tnew', { seq: 103 })
    session.hiddenOutputRestoreReplayingSnapshot = { seq: 100, paintsContent: false }
    session.abandonHiddenOutputRestoreAndDrainPendingForeground('remote-pty', {
      quiet: true,
      preserveReplayState: true
    })
    await settle()

    expect(replies).toEqual(['\x1b[4;384;640t'])
    expect(writes).toEqual(['new'])
  })

  it('answers salvaged pixel-size queries directly, not through an xterm replay', () => {
    const { session, replies, writes } = createRestoreSession()
    bindHiddenStartupRendererQueryWrite(session)
    session.hiddenOutputRestorePendingOverflow = true
    session.queueLiveChunkDuringRestore('dropped\x1b[c\x1b[14t\x1b[16t\x1b[>c', { seq: 130 })

    expect(replies).toEqual(['\x1b[?1;2c', '\x1b[4;384;640t', '\x1b[6;16;8t'])
    expect(writes).toEqual(['\x1b[>c'])
  })
})
