import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { restorePtyModelsAfterPortReplacement } from '../../pty-transport/delivery/pty-model-restore-channel'
import { TerminalStreamPosition } from '../../pty-transport/delivery/terminal-stream-position'
import { createPtyOutputProcessor } from '../../pty-transport/output/pty-output-processor'
import { bindModelRestoreNeededSubscription } from '../output/model-restore-needed-subscription'
import { bindForegroundOutputRefresh } from '../output/foreground-output-refresh'
import { bindLiveDataCallback } from '../output/live-data-callback'
import { bindWritePtyOutputToXterm } from '../output/write-pty-output-to-xterm'
import { ReattachLiveDataDeferral } from '../output/reattach-live-data-deferral'
import { bindDeferredColdRestoreAndSnapshot } from '../deferred-cold-restore-and-snapshot'
import { bindHiddenOutputFloodRepaint } from './hidden-output-flood-repaint'
import { bindAbandonHiddenOutputRestore } from './hidden-output-restore-abandon'
import { bindHiddenOutputRestoreChunk } from './hidden-output-restore-chunk'
import { bindHiddenOutputRestoreDrain } from './hidden-output-restore-drain'
import { HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS } from './hidden-output-restore-limits'
import { bindHiddenOutputRestoreRequest } from './hidden-output-restore-request'
import {
  bindHiddenOutputRestoreDemand,
  bindHiddenOutputRestoreReset,
  initializeHiddenOutputRestoreState
} from './hidden-output-restore-state'
import { bindHiddenOutputRestoreSnapshot } from './hidden-output-restore-snapshot'
import { bindSerializeHiddenOutputSnapshot } from './hidden-output-snapshot-serialize'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const LOCAL_PTY = 'local-pty'

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore installers under test read only the restore, transport and output fields provided here.
  return value as T
}

/** A revealed pane whose hidden-output restore is waiting on main's buffer snapshot. */
function createRevealedPane(getMainBufferSnapshot: () => Promise<unknown>, ptyId = LOCAL_PTY) {
  const writes: string[] = []
  const transport = { getPtyId: () => ptyId }
  vi.stubGlobal('window', { api: { pty: { getMainBufferSnapshot } } })
  const session = testDouble<ConnectPanePtySession>({
    pane: { id: 1, terminal: { options: { scrollback: 1000 } } },
    disposed: false,
    manager: {},
    deps: {
      isVisibleRef: { current: true },
      isActiveRef: { current: true },
      tabId: 'tab-1',
      paneTransportsRef: { current: new Map([[1, transport]]) }
    },
    transport,
    streamPosition: new TerminalStreamPosition(),
    transportStreamGeneration: 1,
    pendingHiddenSnapshotFit: null,
    hiddenStartupRendererQueryPending: '',
    hiddenRendererStateDirty: false,
    canUseMainBufferSnapshot: (id: string | null) => id === ptyId,
    canUseHiddenOutputSnapshot: (id: string | null) => id === ptyId,
    resetHiddenOutputRestoreIfPtyChanged: vi.fn(),
    salvageRendererQueriesFromDiscardedRestoreData: vi.fn(),
    answerSnapshotCoveredQueries: vi.fn(),
    ackHiddenOutputRestoreApplied: vi.fn(),
    rendererSequence: { record: vi.fn() },
    admitStreamBytes: (data: string) => data,
    applyMainBufferSnapshot: async (snapshot: { data: string }) => {
      writes.push(`snapshot:${snapshot.data}`)
    },
    writeAbandonedRestoreGap: () => writes.push('gap-reset'),
    writeRestoreUnavailableWarning: () => writes.push('unavailable-warning'),
    writePtyOutputToXterm: (data: string) => writes.push(data)
  })
  initializeHiddenOutputRestoreState(session)
  bindForegroundOutputRefresh(session)
  bindHiddenOutputFloodRepaint(session)
  bindHiddenOutputRestoreDemand(session)
  bindHiddenOutputRestoreChunk(session)
  bindHiddenOutputRestoreDrain(session)
  bindAbandonHiddenOutputRestore(session)
  bindSerializeHiddenOutputSnapshot(session)
  bindHiddenOutputRestoreRequest(session)
  bindHiddenOutputRestoreReset(session)
  return { session, writes }
}

/** The same pane on a remote host, which can also push images of its own. */
function createRemotePane(getMainBufferSnapshot: () => Promise<unknown>) {
  const { session, writes } = createRevealedPane(getMainBufferSnapshot, 'remote:host@@terminal')
  const record = (data: string): void => {
    // oxlint-disable-next-line no-control-regex -- only the text matters here, not the resets around it.
    const text = data.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*\x07|[ -/]*[0-~])|\x18/g, '')
    if (text) {
      writes.push(text)
    }
  }
  Object.assign(session.pane.terminal, {
    cols: 80,
    rows: 24,
    write: (_data: string, parsed?: () => void) => parsed?.()
  })
  session.reattachDeferral = new ReattachLiveDataDeferral(session)
  bindDeferredColdRestoreAndSnapshot(session)
  bindHiddenOutputRestoreSnapshot(session)
  bindLiveDataCallback(session)
  bindWritePtyOutputToXterm(session)
  Object.assign(session, {
    deps: { ...session.deps, isVisibleRef: { current: true } },
    paneStartup: null,
    structuralReplayCoordinator: { run: async (replay: () => Promise<void>) => await replay() },
    replayWriteQueue: Promise.resolve(),
    isPaneOnAlternateScreen: () => false,
    rememberReattachPayloadAgentSignal: vi.fn(),
    applySnapshotKittyKeyboardModes: vi.fn(),
    chooseReattachReplayReset: () => '',
    hasLiveAgentReattachStatusOrTitleSignal: () => false,
    kittyKeyboardModes: { isAlternateScreen: false, snapshotFlags: 0 },
    skippedQueryCarry: null,
    writeReplayEpilogue: async () => {},
    writeReplayData: record,
    writeReplayDataAsync: async (data: string) => record(data),
    writePtyOutputToXterm: record,
    respondToDiscardedPixelSizeQueries: vi.fn(),
    agentCompletionCoordinator: { observeOutputActivity: vi.fn() },
    observeStartupDraftPasteReadiness: vi.fn(),
    observeLiveMode2031Chunk: vi.fn(),
    mainSideEffectAuthority: true,
    takeHiddenStartupRendererQueryPendingForForeground: () => null,
    metaAfterConsumingCurrentChars: (meta: unknown) => meta,
    rendererSequence: { record: vi.fn(), observeRegression: vi.fn() },
    shouldSkipHiddenRendererOutput: () => false,
    schedulePendingStartupCommandDelivery: vi.fn(),
    sendFocusedReattachFocusInAfterReplay: vi.fn()
  })
  return { session, writes }
}

/** Main's buffer-snapshot IPC, where each request is answered only when the test says so. */
function createSnapshotRequests() {
  const answers: ((snapshot: unknown) => void)[] = []
  const getMainBufferSnapshot = vi.fn(
    () =>
      new Promise<unknown>((resolve) => {
        answers.push(resolve)
      })
  )
  const answer = (
    request: number,
    frame: { data: string; seq: number; pendingDeliveryStartSeq?: number } = {
      data: 'frame',
      seq: 100
    }
  ): void => {
    answers[request]?.({ ...frame, cols: 80, rows: 24 })
  }
  return { getMainBufferSnapshot, answer }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('restores queued output lost on port replacement before draining later live bytes', async () => {
  const { session, writes } = createRevealedPane(async () => ({
    data: 'XY',
    cols: 80,
    rows: 24,
    seq: 2
  }))
  const subscribe = bindModelRestoreNeededSubscription(session)
  subscribe(LOCAL_PTY)
  try {
    session.writePtyOutputToXterm('X', true)
    // Y was queued on the retired port. Only the snapshot contains it.
    restorePtyModelsAfterPortReplacement()
    if (session.hiddenRestore.inFlight) {
      session.queueLiveChunkDuringRestore('Z', { seq: 3 })
      await session.hiddenRestore.inFlight
    } else {
      session.writePtyOutputToXterm('Z', true)
    }
    expect(writes.slice(-2)).toEqual(['snapshot:XY', 'Z'])
  } finally {
    subscribe(null)
  }
})

it('asks the program for lost inline images once, after the last snapshot', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRevealedPane(getMainBufferSnapshot)
  session.requestRemoteProgramRedraw = () => writes.push('ask-redraw')
  session.hiddenDropEpisodes.noteLostInlineImages()
  session.markHiddenOutputRestoreNeeded()
  session.deps.isVisibleRef.current = false
  answer(0)
  await vi.advanceTimersByTimeAsync(0)
  expect(writes).toEqual(['snapshot:frame'])

  session.deps.isVisibleRef.current = true
  session.requestHiddenOutputRestoreIfNeeded()
  session.noteHiddenOutputRestoreFloodBackpressure()
  answer(1)
  await vi.advanceTimersByTimeAsync(0)
  expect(writes).toEqual(['snapshot:frame', 'snapshot:frame'])

  await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
  answer(2)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(writes).toEqual(['snapshot:frame', 'snapshot:frame', 'snapshot:frame', 'ask-redraw'])
})

/** A local pane whose repaint is on its way, fed with raw output by its start position. */
function createFedPane(getMainBufferSnapshot: () => Promise<unknown>) {
  const { session, writes } = createRevealedPane(getMainBufferSnapshot)
  const record = session.writePtyOutputToXterm
  bindWritePtyOutputToXterm(session)
  Object.assign(session, { writePtyOutputToXterm: record, skippedQueryCarry: null })
  const { processData, resetAgentStatusCarry } = createPtyOutputProcessor({})
  session.transport.resetCrossChunkParserState = resetAgentStatusCarry
  const feed = (raw: string, startSeq: number, midEscape?: true): void =>
    processData(
      raw,
      { onData: (data, meta) => session.queueLiveChunkDuringRestore(data, meta) },
      {},
      { seq: startSeq + raw.length, midEscape }
    )
  processData('$ ', {}, {}, { seq: 100 })
  session.streamPosition.anchor(LOCAL_PTY, 100, '')
  session.markHiddenOutputRestoreNeeded()
  return { session, writes, feed }
}

it.each(['drained after the repaint', 'written at the deadline'])(
  'keeps the text behind a block that was only part of a status record, %s',
  async (way) => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session, writes, feed } = createFedPane(getMainBufferSnapshot)
    feed('\x1b]9999;{"state":', 100)
    feed('"working"}\x07text', 116, true)
    if (way === 'drained after the repaint') {
      answer(0)
      await vi.advanceTimersByTimeAsync(100)
    } else {
      session.abandonHiddenOutputRestoreAndDrainPendingForeground(LOCAL_PTY, {
        quiet: true,
        preserveReplayState: true
      })
    }
    expect(writes.at(-1)).toBe('text')
  }
)

it('does not print the rest of a status record that the parser had to forget', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes, feed } = createFedPane(getMainBufferSnapshot)
  const subscribe = bindModelRestoreNeededSubscription(session)
  subscribe(LOCAL_PTY)
  try {
    feed('\x1b]9999;{"state":', 100)
    restorePtyModelsAfterPortReplacement()
    feed('"working"}\x07text', 116, true)
    answer(0, { data: 'frame', seq: 100 })
    await vi.advanceTimersByTimeAsync(100)
    expect(writes.join('')).not.toContain('"working"}')
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
  } finally {
    subscribe(null)
  }
})

it('repaints once more when a status record cut short by lost output hid text', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes, feed } = createFedPane(getMainBufferSnapshot)
  feed('\x1b]9999;{"state":', 100)
  // 116 to 200 was dropped, and the repaint shows it.
  feed('hidden ', 200)
  feed('\x1b]0;title\x07text', 207, true)
  session.streamPosition.anchor(LOCAL_PTY, 200, '')
  answer(0, { data: 'frame', seq: 200 })
  await vi.advanceTimersByTimeAsync(100)
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
  expect(writes).not.toContain('text')
})

it('never writes output an image the host pushed later already shows over that image', async () => {
  const { session, writes } = createRemotePane(async () => null)
  session.replayDataCallback('image at 100', { snapshotSeq: 100 })
  session.dataCallback('older', { seq: 105, rawLength: 5 })
  session.dataCallback('older newer', { seq: 305, rawLength: 11 })
  session.replayDataCallback('image at 299', { snapshotSeq: 299 })
  // The host restarted and counts from zero again: arrival order, not the number, makes this newer.
  session.dataCallback('restarted', { seq: 9, rawLength: 9 })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes).toEqual(['image at 299', ' newer', 'restarted'])
})

it('keeps an image the host pushed while an older repaint was on its way', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  session.markHiddenOutputRestoreNeeded()
  session.dataCallback('older', { seq: 105, rawLength: 5 })
  session.replayDataCallback('image at 300', { snapshotSeq: 300 })
  await vi.advanceTimersByTimeAsync(10)
  answer(0)
  await vi.advanceTimersByTimeAsync(100)
  expect(session.hiddenRestore.needed).toBe(false)
  // Held back by the host while it answered, so it starts before the image's end.
  session.dataCallback('300 live', { seq: 305, rawLength: 8 })
  expect(writes).toEqual(['image at 300', ' live'])
})

it('still writes held output when a blank image wipes the one that showed it', async () => {
  const { session, writes } = createRemotePane(async () => null)
  session.replayDataCallback('image at 100', { snapshotSeq: 100 })
  session.dataCallback('kept', { seq: 104, rawLength: 4 })
  let wiped = false
  session.structuralReplayCoordinator.run = async (replay) => {
    await replay()
    if (!wiped) {
      wiped = true
      session.replayDataCallback('', { snapshotSeq: 200 })
    }
  }
  session.replayDataCallback('image at 200', { snapshotSeq: 200 })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.at(-1)).toBe('kept')
})

it.each([
  ['shows the rest of a chunk that a repaint covers in part', 'done $ ', ['$ '], 1],
  ['repaints instead of printing the rest of an escape a repaint cut', 'abc\x1b[31m', [], 2],
  ['repaints instead of printing half of an emoji a repaint cut', 'done\u{1f600}$ ', [], 2]
])('%s', async (_name, chunk, shown, repaints) => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  session.markHiddenOutputRestoreNeeded()
  answer(0)
  await vi.advanceTimersByTimeAsync(100)
  writes.length = 0
  // The repaint shows the stream up to 100, five characters into this chunk.
  session.dataCallback(chunk, { seq: 95 + chunk.length, rawLength: chunk.length })
  await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
  expect(writes).toEqual(shown)
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(repaints)
})

it.each([
  ['in time', 5_000],
  ['late', 20_000],
  ['after the loss was disclosed', 40_000]
])(
  'asks for one repaint at a time and ends on the newest screen, answered %s',
  async (_name, answeredAt) => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session, writes } = createRemotePane(getMainBufferSnapshot)
    session.requestRemoteProgramRedraw = vi.fn()
    session.markHiddenOutputRestoreNeeded()
    session.dataCallback('live', { seq: 104, rawLength: 4 })
    // The deadline shows the waiting output and leaves the repaint for later.
    await vi.advanceTimersByTimeAsync(answeredAt)
    expect(writes).toContain('live')
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)

    answer(0, { data: 'old screen', seq: 100 })
    await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
    answer(1, { data: 'newest screen', seq: 104 })
    await vi.advanceTimersByTimeAsync(100)
    expect(writes).not.toContain('old screen')
    expect(writes.at(-1)).toBe('newest screen')
    expect(session.hiddenRestore.needed).toBe(false)
  }
)

it.each([
  ['with more output still to send', 130, 'later', 145, 5],
  ['with everything sent', 140, 'later', 145, 5],
  ['with more output still to send, before a shell restart', 130, 'fresh', 5, 5],
  ['with everything sent, before a shell restart', 140, 'fresh', 5, 5]
])(
  'writes output once when the repaint overtakes it %s',
  async (_name, pendingDeliveryStartSeq, next, seq, rawLength) => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session, writes } = createRemotePane(getMainBufferSnapshot)
    session.dataCallback('row 1.....', { seq: 110, rawLength: 10 })
    session.markHiddenOutputRestoreNeeded()
    answer(0, { data: 'rows 1 to 4', seq: 140, pendingDeliveryStartSeq })
    await vi.advanceTimersByTimeAsync(100)
    writes.length = 0
    session.dataCallback('row 2.....', { seq: 120, rawLength: 10 })
    session.dataCallback('row 3.....', { seq: 130, rawLength: 10 })
    session.dataCallback('row 4.....', { seq: 140, rawLength: 10 })
    session.dataCallback(next, { seq, rawLength })
    expect(writes).toEqual([next])
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)
  }
)

it.each([
  ['with output from before the request', true, 130],
  ['with output from before the request and everything sent', true, 140],
  ['in a pane that had received nothing', false, 140]
])(
  'keeps the output of a shell that restarted while the repaint was requested, %s',
  async (_name, arrivedBefore, pendingDeliveryStartSeq) => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session, writes } = createRemotePane(getMainBufferSnapshot)
    if (arrivedBefore) {
      session.dataCallback('old', { seq: 140, rawLength: 3 })
    }
    session.markHiddenOutputRestoreNeeded()
    session.dataCallback('new 1', { seq: 5, rawLength: 5 })
    answer(0, { data: 'old screen', seq: 140, pendingDeliveryStartSeq })
    await vi.advanceTimersByTimeAsync(100)
    writes.length = 0
    session.dataCallback('new 2', { seq: 10, rawLength: 5 })
    session.dataCallback('new 3', { seq: 15, rawLength: 5 })
    expect(writes).toEqual(['new 2', 'new 3'])
  }
)

it('keeps output after a gap that may belong to a renumbered stream', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  session.dataCallback('row 1.....', { seq: 110, rawLength: 10 })
  session.markHiddenOutputRestoreNeeded()
  answer(0, { data: 'old screen', seq: 900, pendingDeliveryStartSeq: 900 })
  await vi.advanceTimersByTimeAsync(100)
  session.dataCallback('row 2.....', { seq: 210, rawLength: 10 })
  session.dataCallback('row 3.....', { seq: 220, rawLength: 10 })
  answer(1, { data: 'rows 1 and 2', seq: 210, pendingDeliveryStartSeq: 210 })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.slice(-2)).toEqual(['rows 1 and 2', 'row 3.....'])
})

it('repaints again when output was dropped while a repaint was being drawn', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  const drawn = Promise.withResolvers<void>()
  session.structuralReplayCoordinator.run = async (replay) => {
    await replay()
    await drawn.promise
  }
  session.markHiddenOutputRestoreNeeded()
  answer(0, { data: 'old screen', seq: 100 })
  await vi.advanceTimersByTimeAsync(1_000)
  session.noteHiddenOutputRestoreFloodBackpressure()
  await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
  drawn.resolve()
  await vi.advanceTimersByTimeAsync(100)
  answer(1, { data: 'newest screen', seq: 104 })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.filter((text) => text.endsWith('screen'))).toEqual(['old screen', 'newest screen'])
})

it('discloses the loss once after 35 seconds over all requests, and still repaints later', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  session.writeRestoreUnavailableWarning = () => writes.push('output was skipped')
  const lines = (): number => writes.filter((text) => text === 'output was skipped').length
  const printFor = async (seconds: number): Promise<void> => {
    for (let second = 0; second < seconds; second++) {
      session.dataCallback('live', { seq: 104, rawLength: 4 })
      await vi.advanceTimersByTimeAsync(1_000)
    }
  }
  session.markHiddenOutputRestoreNeeded()
  await printFor(20)
  answer(0, { data: 'too late', seq: 100 })
  await printFor(14)
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
  expect(lines()).toBe(0)
  await printFor(6)
  expect(lines()).toBe(1)

  answer(1, { data: 'too late', seq: 100 })
  await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
  answer(2, { data: 'newest screen', seq: 104 })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.at(-1)).toBe('newest screen')
  expect(lines()).toBe(1)
})

it('discloses every loss it gives up on, and repairs them once the terminal is quiet', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  session.writeRestoreUnavailableWarning = () => writes.push('output was skipped')
  const lines = (): number => writes.filter((text) => text === 'output was skipped').length
  const loseWhilePrinting = async (): Promise<void> => {
    session.markHiddenOutputRestoreNeeded()
    for (let printed = 0; printed < 200; printed++) {
      session.dataCallback('live', { seq: 104, rawLength: 4 })
      await vi.advanceTimersByTimeAsync(100)
      if (session.hiddenRestore.inFlight === null) {
        answer(getMainBufferSnapshot.mock.calls.length - 1, { data: 'too late', seq: 100 })
      }
    }
  }
  // Every answer comes too late while the program prints, and nothing asks until it stops.
  await loseWhilePrinting()
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(6)
  expect(lines()).toBe(1)
  await loseWhilePrinting()
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(12)
  expect(lines()).toBe(2)

  await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS + 1_000)
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(13)
  answer(12, { data: 'whole screen', seq: 200 })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes).not.toContain('too late')
  expect(lines()).toBe(2)
  expect(writes.at(-1)).toBe('whole screen')
})

it.each(['a restore marker', 'a drop marker'])(
  'discloses and repairs output lost during the last ask for an earlier loss, seen by %s',
  async (marker) => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session, writes } = createRemotePane(getMainBufferSnapshot)
    session.writeRestoreUnavailableWarning = () => writes.push('output was skipped')
    const lines = (): number => writes.filter((text) => text === 'output was skipped').length
    const printFor = async (seconds: number): Promise<void> => {
      for (let printed = 0; printed < seconds * 10; printed++) {
        session.dataCallback('live', { seq: 104, rawLength: 4 })
        await vi.advanceTimersByTimeAsync(100)
        if (session.hiddenRestore.inFlight === null) {
          answer(getMainBufferSnapshot.mock.calls.length - 1, { data: 'too late', seq: 100 })
        }
      }
    }
    session.markHiddenOutputRestoreNeeded()
    await printFor(20)
    expect(lines()).toBe(1)
    await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
    expect(getMainBufferSnapshot).toHaveBeenCalledTimes(7)
    await printFor(5)
    if (marker === 'a drop marker') {
      session.dataCallback('', { droppedOutput: true })
    } else {
      session.markHiddenOutputRestoreNeeded()
    }
    await printFor(20)
    expect(lines()).toBe(2)

    await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
    answer(getMainBufferSnapshot.mock.calls.length - 1, { data: 'whole screen', seq: 200 })
    await vi.advanceTimersByTimeAsync(100)
    expect(writes.at(-1)).toBe('whole screen')
  }
)

it("never takes the pane's own screen for a repair of what it lost", async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  session.markHiddenOutputRestoreNeeded()
  const own = { data: 'own screen', seq: 104, source: 'renderer', hostCopyLate: true }
  answer(0, own)
  await vi.advanceTimersByTimeAsync(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
  answer(1, { data: 'whole screen', seq: 104 })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes).not.toContain('own screen')
  expect(writes.at(-1)).toBe('whole screen')
})

it('still discloses a loss whose 35 seconds ran out while the tab was hidden', async () => {
  const failures: (() => void)[] = []
  const { session, writes } = createRemotePane(async () => null)
  session.canUseMainBufferSnapshot = (ptyId): ptyId is string => ptyId === LOCAL_PTY
  Object.assign(session.transport, {
    serializeBuffer: vi.fn(),
    serializeBufferOutcome: () =>
      new Promise((_resolve, reject) => {
        failures.push(() => reject(new Error('Request timed out')))
      })
  })
  session.writeRestoreUnavailableWarning = () => {
    if (session.deps.isVisibleRef.current) {
      writes.push('output was skipped')
    }
  }
  const lines = (): number => writes.filter((text) => text === 'output was skipped').length
  session.markHiddenOutputRestoreNeeded()
  session.deps.isVisibleRef.current = false
  await vi.advanceTimersByTimeAsync(36_000)
  failures[0]?.()
  await vi.advanceTimersByTimeAsync(100)
  session.deps.isVisibleRef.current = true
  for (let request = 1; request < 7; request++) {
    await vi.advanceTimersByTimeAsync(10_000)
    failures[request]?.()
    await vi.advanceTimersByTimeAsync(100)
    // The seventh refusal discloses too, so the overdue notice must already be there.
    expect(lines()).toBe(1)
  }
  expect(failures).toHaveLength(7)
})
