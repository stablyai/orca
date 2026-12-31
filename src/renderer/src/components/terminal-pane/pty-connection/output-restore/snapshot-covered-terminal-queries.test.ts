import { answerQueriesOf, withoutAnsweredQueries } from './answered-queries'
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
import { RendererOrderedSequence } from '../output/renderer-ordered-sequence'
import { createRemotePane } from './hidden-output-restore-pane-fixture'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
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
    deps: { isVisibleRef: { current: false } },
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
    shouldAnswerPaneOscColorQueries: () => false
  } as unknown as ConnectPanePtySession
  initializeHiddenOutputRestoreState(session)
  session.hiddenRestore.owe('remote-pty')
  session.restoredSnapshot.set('remote-pty', { seq: 100 }, true)
  bindHiddenOutputRestoreChunk(session)
  bindHiddenOutputRestoreDrain(session)
  bindAbandonHiddenOutputRestore(session)
  const arrive = (data: string, seq: number): void =>
    session.unwrittenOutput.noteArrival('remote-pty', session.transportStreamGeneration, data, {
      seq
    })
  return {
    session,
    arrive,
    queue: (data: string, seq: number): void => {
      arrive(data, seq)
      session.queueLiveChunkDuringRestore(data, { seq })
    },
    terminal,
    replies,
    writes,
    write,
    settle: () => new Promise<void>((resolve) => terminal.write(new Uint8Array(0), resolve))
  }
}

describe('snapshot-covered terminal queries', () => {
  it('answers a queued Codex exit DA1 once after preceding terminal reports', async () => {
    const { session, queue, replies, writes, write, settle } = createRestoreSession()
    write('\x1b[?1$p')
    queue('old display\x1b[6n\x1b[c', 100)
    expect(session.drainPendingLiveChunksAfterSnapshot(100)).toBe('drained')
    await settle()

    expect(replies).toEqual(['\x1b[?1;2$y', '\x1b[?1;2c'])
    expect(writes).toEqual(['\x1b[?1$p'])
    expect(session.hiddenRestoreQueue.chunks).toHaveLength(0)
  })

  it.each([
    ['only the rest of a dropped block that an image cut', ['a\x1b[cb\x1b[c'], 4, [0], 1, 0],
    ['output that still waits before what was dropped', ['a\x1b[c', 'b\x1b[c'], 0, [1], 1, 1],
    ['a query over two dropped blocks', ['a\x1b[', 'cb'], 0, [0, 1], 1, 0],
    ['a dropped query whose start was written', ['a\x1b[', 'cb'], 3, [1], 1, 0],
    ['nothing in text behind lost output', ['a\x1b[', 'cb'], 0, [0, 1], 0, 0, 1]
  ])('answers %s', (_what, blocks, shownSeq, dropped, answered, answeredLater, lost = 0) => {
    const { session, arrive, replies } = createRestoreSession()
    const ends = blocks.map(
      (_block, index) => blocks.slice(0, index + 1).join('').length + index * lost
    )
    blocks.forEach((data, index) => arrive(data, ends[index]))
    session.unwrittenOutput.takeCovered(shownSeq, {})
    // Asked twice, it answers once.
    for (const index of [...dropped, ...dropped]) {
      answerQueriesOf(session, { data: blocks[index], seq: ends[index] }, 'sizes-and-attributes')
    }
    expect(replies).toHaveLength(answered)
    const { queries } = session.unwrittenOutput.takeCovered(ends.at(-1), {})
    expect(queries).toHaveLength(answeredLater)
  })

  it('answers a held query at once only when none of it is in the terminal', () => {
    const { session, arrive, replies } = createRestoreSession()
    arrive('a\x1b', 2)
    arrive('[cb\x1b[c', 8)
    const held = { data: '[cb\x1b[c', seq: 8, rawLength: 6 }
    answerQueriesOf(session, held, 'sizes-and-attributes', true)
    expect(replies).toHaveLength(1)
    const kept = { ...held, data: '\x1b[cb\x1b[c', heldBefore: '\x1b' }
    answerQueriesOf(session, kept, 'sizes-and-attributes', true)
    expect(replies).toHaveLength(2)
    expect(session.unwrittenOutput.takeCovered(8, {}).queries).toEqual([])
  })

  it('answers a split DA1 covered by a snapshot without repainting covered text', async () => {
    const { session, queue, replies, writes, settle } = createRestoreSession()
    queue('old display\x1b[', 99)
    queue('c', 100)
    session.drainPendingLiveChunksAfterSnapshot(100)
    await settle()

    expect(replies).toEqual(['\x1b[?1;2c'])
    expect(writes).toEqual([])
  })

  it('answers a live DA1 suppressed by a completed snapshot and preserves newer display bytes', async () => {
    const { session, arrive, replies, writes, settle } = createRestoreSession()
    arrive('old\x1b[cnew', 103)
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
    const { session, arrive, replies, writes, settle } = createRestoreSession()
    arrive('\x1b[', 99)
    session.reconcileChunkAgainstRestoredSnapshot('\x1b[', { seq: 99 })
    session.transportStreamGeneration += 1
    arrive('c', 100)
    session.reconcileChunkAgainstRestoredSnapshot('c', { seq: 100 })
    await settle()

    expect(replies).toEqual([])
    expect(writes).toEqual([])
  })

  it('does not answer the same covered DA1 again or reply after stream replacement', async () => {
    const { session, arrive, replies, settle } = createRestoreSession()
    arrive('\x1b[c', 90)
    session.reconcileChunkAgainstRestoredSnapshot('\x1b[c', { seq: 90 })
    session.reconcileChunkAgainstRestoredSnapshot('\x1b[c', { seq: 90 })
    await settle()
    expect(replies).toEqual(['\x1b[?1;2c'])

    arrive('\x1b[c', 100)
    session.reconcileChunkAgainstRestoredSnapshot('\x1b[c', { seq: 100 })
    session.transportStreamGeneration += 1
    await settle()
    expect(replies).toEqual(['\x1b[?1;2c'])
  })

  // OpenCode picks its character widths from this reply; without it Indic and emoji text misaligns.
  it.each(['\x1b[>0q', '\x1b[>q'])(
    'answers a covered version query %j once, like a live one',
    async (query) => {
      const live = createRestoreSession()
      live.write(query)
      await live.settle()
      expect(live.replies).toHaveLength(1)

      const { session, arrive, replies, writes, settle } = createRestoreSession()
      arrive(`${query}\x1b[c`, 90)
      session.reconcileChunkAgainstRestoredSnapshot(`${query}\x1b[c`, { seq: 90 })
      session.reconcileChunkAgainstRestoredSnapshot(`${query}\x1b[c`, { seq: 90 })
      await settle()

      expect(replies).toEqual([...live.replies, '\x1b[?1;2c'])
      expect(writes).toEqual([])
    }
  )

  it.each([{ seq: 7 }, {}])('answers a version query in held output only at once %j', (meta) => {
    const { session, arrive, replies } = createRestoreSession()
    const data = 'a\x1b[>0qb'
    arrive(data, 7)
    answerQueriesOf(session, { data, ...meta }, 'sizes-and-attributes')
    expect(replies).toEqual([expect.stringContaining('\x1bP>|xterm.js')])
    expect(withoutAnsweredQueries(data, 'sizes-and-attributes')).toBe('ab')
  })

  it('answers a covered DA1 and pixel-size burst in query order', async () => {
    const { session, queue, replies, writes, settle } = createRestoreSession()
    queue('\x1b[c\x1b[14t\x1b[16t', 100)
    session.drainPendingLiveChunksAfterSnapshot(100)
    await settle()

    expect(replies).toEqual(['\x1b[?1;2c', '\x1b[4;384;640t', '\x1b[6;16;8t'])
    expect(writes).toEqual([])
  })
})

it('answers a query in a hidden block that lost a status record', () => {
  const { session } = createRemotePane(async () => null)
  const reply = vi.fn(() => true)
  session.terminalCapabilityRepliesDisposable = {
    dispose: vi.fn(),
    replyPrimaryDeviceAttributesQuery: reply,
    setMode2031Subscribed: vi.fn()
  }
  session.deps.isVisibleRef.current = false
  session.rendererSequence = new RendererOrderedSequence(session)
  session.rendererSequence.record({ seq: 400 })
  session.dataCallback('ab\x1b[ctail', { seq: 60, rawLength: 60 })
  expect(reply).toHaveBeenCalledOnce()
})
