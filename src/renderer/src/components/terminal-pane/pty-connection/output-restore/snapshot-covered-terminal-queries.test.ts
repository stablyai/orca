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
import { initializeHiddenOutputRestoreState } from './hidden-output-restore-state'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { ReattachLiveDataDeferral } from '../output/reattach-live-data-deferral'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these installers only access the supplied restore, transport and output fields.
  const session = {
    pane: { terminal },
    deps: { isVisibleRef: { current: false }, replayingPanesRef: { current: new Map() } },
    terminalCapabilityRepliesDisposable: capabilityReplies,
    transport: { getPtyId: () => 'remote-pty' },
    transportStreamGeneration: 1,
    canUseHiddenOutputSnapshot: () => true,
    armHiddenOutputRestoreForegroundDeadline: vi.fn(),
    writePtyOutputToXterm: write,
    admitStreamBytes: (data: string) => data,
    rendererSequence: { record: vi.fn() },
    salvageRendererQueriesFromDiscardedRestoreData: vi.fn(),
    respondToDiscardedPixelSizeQueries: createDiscardedPixelSizeQueryResponder(terminal, sendReply),
    sendDesktopQueryReplyImmediate: sendReply,
    shouldAnswerPaneOscColorQueries: () => true
  } as unknown as ConnectPanePtySession
  initializeHiddenOutputRestoreState(session)
  session.hiddenRestore.owe('remote-pty')
  session.restoredSnapshot.set('remote-pty', { seq: 100 }, true)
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

    expect(replies).toEqual(['\x1b[?1;2$y', '\x1b[1;1R', '\x1b[?1;2c'])
    expect(writes).toEqual(['\x1b[?1$p'])
    expect(session.hiddenRestoreQueue.chunks).toHaveLength(0)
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

  it.each([
    ['status', '\x1b[5n', '\x1b[0n'],
    ['cursor position', '\x1b[6n', '\x1b[1;4R'],
    ['private cursor position', '\x1b[?6n', '\x1b[?1;4R'],
    ['color scheme', '\x1b[?996n', '\x1b[?997;1n'],
    ['secondary attributes', '\x1b[>c', '\x1b[>0;276;0c'],
    ['private mode', '\x1b[?2004$p', '\x1b[?2004;2$y'],
    ['mode', '\x1b[4$p', '\x1b[4;2$y'],
    ['cursor style', '\x1bP$q q\x1b\\', '\x1bP1$r2 q\x1b\\'],
    ['background', '\x1b]11;?\x07', '\x1b]11;rgb:1010/1111/1212\x1b\\']
  ])('answers a covered %s query once inside an unfinished sequence', async (_, query, reply) => {
    const { session, terminal, replies, write, settle } = createRestoreSession()
    terminal.options.theme = { background: '#101112' }
    write('now\x1b[3')
    session.reconcileChunkAgainstRestoredSnapshot(query, { seq: 90 })
    session.reconcileChunkAgainstRestoredSnapshot(query, { seq: 90 })
    write('1mred')
    await settle()

    expect(replies).toEqual([reply])
    expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe('nowred')
  })

  it('answers a covered DA1 and pixel-size burst in query order', async () => {
    const { session, replies, writes, settle } = createRestoreSession()
    session.queueLiveChunkDuringRestore('\x1b[c\x1b[14t\x1b[16t', { seq: 100 })
    session.drainPendingLiveChunksAfterSnapshot(100)
    await settle()

    expect(replies).toEqual(['\x1b[?1;2c', '\x1b[4;384;640t', '\x1b[6;16;8t'])
    expect(writes).toEqual([])
  })

  it('answers each query once in writes that an image replaced before xterm got them', async () => {
    const { session, replies, writes, settle } = createRestoreSession()
    session.answerQueriesInDroppedWrites([
      { data: 'old\x1b[5n display\x1b[' },
      { data: 'c\x1b[14t' },
      { data: 'end' }
    ])
    await settle()

    expect(replies).toEqual(['\x1b[0n', '\x1b[?1;2c', '\x1b[4;384;640t'])
    expect(writes).toEqual([])
  })

  it('answers queries of held output that overflows while an image is drawn', async () => {
    const { session, replies, settle } = createRestoreSession()
    const dataCallback = vi.fn()
    Object.assign(session, { dataCallback })
    const deferral = new ReattachLiveDataDeferral(session)
    const hold = (data: string): void =>
      deferral.defer({ data, ptyId: 'remote-pty', streamGeneration: 1, imagesBefore: 0 })
    deferral.begin(1)
    hold('old\x1b[')
    hold('5n\x1b[c')
    hold('x'.repeat(512 * 1024))
    deferral.finish(true, 1)
    await settle()

    expect(replies).toEqual(['\x1b[0n', '\x1b[?1;2c'])
    expect(dataCallback).toHaveBeenCalledOnce()
  })
})
