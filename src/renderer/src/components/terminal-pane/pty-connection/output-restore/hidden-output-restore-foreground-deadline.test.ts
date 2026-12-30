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
  const answer = (request: number, frame: object = {}): void => {
    answers[request]?.({ data: 'frame', seq: 100, ...frame, cols: 80, rows: 24 })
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

// A flood outran the restore: more was queued than the pane may hold.
it.each([
  ['shows the oldest of it', [550_000], '5678'],
  ['ends before what was dropped', [100_000, 650_000], '678'],
  ['was refused, but the host pushed one', [], '78']
])('loses no queued output when the image %s', async (_name, images, tail) => {
  const { getMainBufferSnapshot } = createSnapshotRequests()
  const requests: ((snapshot: unknown) => void)[] = []
  getMainBufferSnapshot.mockImplementation(() => new Promise((resolve) => requests.push(resolve)))
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  const deliver = (block: number): void =>
    session.dataCallback(String(block).repeat(100_000), {
      seq: (block + 1) * 100_000,
      rawLength: 100_000
    })
  session.markHiddenOutputRestoreNeeded()
  for (let block = 0; block < 7; block += 1) {
    deliver(block)
  }
  if (images.length === 0) {
    session.replayDataCallback('image', { snapshotSeq: 700_000 })
    await vi.advanceTimersByTimeAsync(10)
    deliver(7)
    session.abandonHiddenOutputRestoreAndDrainPendingForeground('remote:host@@terminal', {
      quiet: true
    })
  }
  for (const [request, seq] of images.entries()) {
    requests[request]({ data: 'image', cols: 80, rows: 24, seq })
    await vi.advanceTimersByTimeAsync(10)
    if (request === 0) {
      deliver(7)
    }
  }
  deliver(8)
  await vi.advanceTimersByTimeAsync(10)
  const shown = writes.slice(writes.lastIndexOf('image') + 1).join('')
  expect(shown.replace(/(.)\1*/g, '$1')).toBe(tail)
  expect(shown).toHaveLength(900_000 - (images.at(-1) ?? 700_000))
})

// Each 'busy' answer or image comes while another full queue of output passes.
it.each([
  ['the host is too busy to answer at first', ['busy', 'busy', 10]],
  ['output outruns more repaints than one restore may take', [1, 2, 3, 4, 16]]
])('loses no queued output when %s', async (_name, answers) => {
  const { session, writes } = createRemotePane(async () => null)
  const requests: ((outcome: unknown) => void)[] = []
  session.canUseMainBufferSnapshot = (_id): _id is string => false
  Object.assign(session.transport, {
    serializeBuffer: () => null,
    serializeBufferOutcome: () => new Promise((resolve) => requests.push(resolve))
  })
  let block = 0
  const deliver = (count: number): void => {
    for (const end = block + count; block < end; block += 1) {
      session.dataCallback(String.fromCharCode(97 + block).repeat(200_000), {
        seq: (block + 1) * 200_000,
        rawLength: 200_000
      })
    }
  }
  session.markHiddenOutputRestoreNeeded()
  deliver(4)
  for (const [request, answer] of answers.entries()) {
    expect(requests).toHaveLength(request + 1)
    requests[request](
      typeof answer === 'number'
        ? {
            availability: { kind: 'snapshot' },
            snapshot: { data: 'image', cols: 80, rows: 24, seq: answer * 200_000 }
          }
        : {
            availability: { kind: 'retry-worthy', cause: 'host-pending-output-overflowed' },
            snapshot: null
          }
    )
    if (request < answers.length - 1) {
      deliver(3)
    }
    await vi.advanceTimersByTimeAsync(60)
  }
  deliver(1)
  await vi.advanceTimersByTimeAsync(10)
  const shown = writes.slice(writes.lastIndexOf('image') + 1).join('')
  const last = Number(answers.at(-1))
  expect(writes).not.toContain('gap-reset')
  expect(shown).toHaveLength(Math.max(0, (block - last) * 200_000))
  expect(shown.replace(/(.)\1*/g, '$1')).toBe('abcdefghijklmnopqrstuvwxyz'.slice(last, block))
})

// The host refuses a repaint, or can no longer answer because the shell ended.
it.each([
  ['the shell ends', true, false],
  ['the shell ends while a pushed image paints', true, true],
  ['a restore is given up while a pushed image paints', false, true]
])('shows held output once and in order when %s', async (_name, ends, pushed) => {
  const { session, writes } = createRemotePane(async () => null)
  const ptyId = session.transport.getPtyId()
  session.serializeHiddenOutputSnapshot = () => new Promise(() => {})
  session.markHiddenOutputRestoreNeeded()
  session.dataCallback('older', { seq: 105, rawLength: 5 })
  let paint = (): void => {}
  if (pushed) {
    session.structuralReplayCoordinator.run = async (replay) => {
      await new Promise<void>((resolve) => (paint = resolve))
      await replay()
    }
    session.replayDataCallback('image at 103', { snapshotSeq: 103 })
    session.dataCallback(' newer', { seq: 111, rawLength: 6 })
    await vi.advanceTimersByTimeAsync(10)
  }
  if (ends) {
    session.transport.getPtyId = () => null
    session.handledExitPtyId = ptyId
    session.writeHeldOutputOfEndedPty(ptyId ?? '')
  } else {
    session.abandonHiddenOutputRestoreAndDrainPendingForeground(ptyId ?? '', { quiet: true })
  }
  paint()
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.filter((write) => write !== 'gap-reset')).toEqual(
    pushed ? ['image at 103', 'er', ' newer'] : ['older']
  )
})

it('shows no gap when more blocks arrive behind a pushed image than its queue can hold', async () => {
  const requests: ((snapshot: unknown) => void)[] = []
  const { session, writes } = createRemotePane(
    () => new Promise((resolve) => requests.push(resolve))
  )
  const answer = (seq: number): void =>
    requests.shift()?.({ data: 'image', cols: 80, rows: 24, seq })
  session.markHiddenOutputRestoreNeeded()
  session.replayDataCallback('image at 100', { snapshotSeq: 100 })
  for (let block = 0; block < 1100; block += 1) {
    session.dataCallback(`${1000 + block},`, { seq: 105 + block * 5, rawLength: 5 })
  }
  await vi.advanceTimersByTimeAsync(100)
  answer(200)
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.slice(writes.lastIndexOf('image') + 1)).toEqual([])
  answer(100 + 1098 * 5)
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.slice(writes.lastIndexOf('image') + 1).join('')).toBe('2098,2099,')
})

it.each([
  ['goes on from an image the host pushed', true, 200, 0, [' live'], 1],
  ['cuts what an older host sends across its own image', true, 195, 0, [' live'], 1],
  ['cuts it too when the pane never asked for an image', false, 195, 0, [' live'], 0],
  ['repaints when it cannot tell where to cut', false, 195, 3, [], 1]
])('%s', async (_name, asked, start, stripped, shown, repaints) => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  if (asked) {
    session.markHiddenOutputRestoreNeeded()
    answer(0)
    await vi.advanceTimersByTimeAsync(100)
  }
  session.replayDataCallback('image at 200', { snapshotSeq: 200 })
  await vi.advanceTimersByTimeAsync(100)
  writes.length = 0
  session.dataCallback(' live'.padStart(205 - start - stripped, '.'), {
    seq: 205,
    rawLength: 205 - start
  })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes).toEqual(shown)
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(repaints)
})

it('cuts what an older host sent across its image when the shell ends while that image paints', async () => {
  const { session, writes } = createRemotePane(async () => null)
  const ptyId = session.transport.getPtyId()
  session.replayDataCallback('image at 200', { snapshotSeq: 200 })
  session.dataCallback('..... live', { seq: 205, rawLength: 10 })
  session.transport.getPtyId = () => null
  session.handledExitPtyId = ptyId
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.at(-1)).toBe(' live')
})

it.each([
  ['before', 'one\r\n\x1b]9999;{"state":"working"}\x07two\r\nbye', 35],
  ['after', 'one\r\ntwo\r\n\x1b]9999;{"state":"working"}\x07bye', 8]
])(
  'cuts it exactly when the app took a status report out of it %s the end of that image',
  async (_where, output, snapshotSeq) => {
    const { session, writes } = createRemotePane(async () => null)
    const ptyId = session.transport.getPtyId()
    session.replayDataCallback('one\r\ntwo', { snapshotSeq })
    createPtyOutputProcessor({}).processData(output, { onData: session.dataCallback }, undefined, {
      seq: output.length,
      rawLength: output.length
    })
    session.transport.getPtyId = () => null
    session.handledExitPtyId = ptyId
    await vi.advanceTimersByTimeAsync(100)
    expect(writes.slice(1)).toEqual(['\r\nbye'])
  }
)

it.each([
  ['arrives after', '\x07', false],
  ['waited for', '\x07', true],
  ['is split by', '', true]
])('writes the clipboard once for output that %s an older host image', async (_how, end, held) => {
  const output = 'one\x1b]52;c;aGk=\x07two'
  const { session } = createRemotePane(async () => null)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  const pushImage = () =>
    session.replayDataCallback('one', {
      snapshotSeq: end ? output.length - 3 : output.length - 4,
      ...(end ? {} : { pendingEscapeTailAnsi: '\x1b]52;c;aGk=' })
    })
  const print = () => session.dataCallback(output, { seq: output.length, rawLength: output.length })
  if (held) {
    session.replayDataCallback('', { snapshotSeq: 0 })
    print()
    pushImage()
  } else {
    pushImage()
    await vi.advanceTimersByTimeAsync(100)
    print()
  }
  await vi.advanceTimersByTimeAsync(100)
  // An image that ends inside the write already holds its start.
  expect((end ? '' : '\x1b]52;c;aGk=') + written).toBe(
    end ? '\x18\x1b^\x1b\\\x1b]52;c;aGk=\x07two' : '\x1b]52;c;aGk=\x07two'
  )
})

const STATUS = '\x1b]9999;{"state":"working"}\x07'
it.each([
  ['a color', 'abc\x1b[', `31mred${STATUS}done`, '\x1b[', '31mreddone', ''],
  ['a status report', `abc${STATUS.slice(0, 20)}`, `${STATUS.slice(20)}done`, '', '\x18done', ''],
  ['a status report split before it', 'abc', `${STATUS}done`, '', '\x18done', STATUS.slice(0, 20)]
])(
  'finishes %s that an image ends in when the shell ends while it paints',
  async (_what, shown, rest, rearmed, drawn, splitAfter) => {
    const output = shown + rest
    const image = splitAfter ? shown.length + splitAfter.length + 2 : shown.length
    const escape = output.slice(3, image)
    for (const isOlderHost of [true, false]) {
      const { session } = createRemotePane(async () => null)
      const ptyId = session.transport.getPtyId()
      let written = isOlderHost ? '' : escape
      session.writePtyOutputToXterm = (data) => {
        written += data
      }
      const processor = createPtyOutputProcessor({})
      const split = splitAfter ? shown.length + splitAfter.length : 0
      const print = (start: number, end: number): void =>
        processor.processData(
          output.slice(start, end),
          { onData: session.dataCallback },
          undefined,
          { seq: end, rawLength: end - start }
        )
      if (split) {
        print(0, split)
        written = isOlderHost ? '' : escape
      }
      session.replayDataCallback('abc', {
        snapshotSeq: image,
        ...(isOlderHost ? {} : { pendingEscapeTailAnsi: escape })
      })
      print(split, output.length)
      session.transport.getPtyId = () => null
      session.handledExitPtyId = ptyId
      await vi.advanceTimersByTimeAsync(100)
      expect(written).toBe((isOlderHost ? rearmed : escape) + drawn)
    }
  }
)

it.each([['\x1b]8;;https://exa'], ['']])(
  'keeps the rest of a link hidden after a clipboard write behind an image (%j)',
  async (pendingEscapeTailAnsi) => {
    const { session } = createRemotePane(async () => null)
    let written = ''
    session.writePtyOutputToXterm = (data) => {
      written += data
    }
    const output = 'one\x1b]52;c;aGk=\x07\x1b]8;;https://exa'
    session.replayDataCallback('', { snapshotSeq: 0 })
    session.dataCallback(output, { seq: output.length, rawLength: output.length })
    session.replayDataCallback('one', { snapshotSeq: output.length, pendingEscapeTailAnsi })
    await vi.advanceTimersByTimeAsync(100)
    expect(written).toBe(
      `\x18\x1b^\x1b\\\x1b]52;c;aGk=\x07${pendingEscapeTailAnsi || '\x1b]x;\x1b]8;;https://exa'}`
    )
  }
)

it('finishes an escape that an older host left out of the image it pushed', async () => {
  const { session } = createRemotePane(async () => null)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  session.replayDataCallback('abc', { snapshotSeq: 5 })
  await vi.advanceTimersByTimeAsync(100)
  session.dataCallback('abc\x1b[31mred', { seq: 11, rawLength: 11 })
  expect(written).toBe('\x1b[31mred')
})

it.each([
  ['pushed', true],
  ['requested', false]
])(
  'writes output whole after a blank image the host %s wiped the older one',
  async (_how, pushed) => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session, writes } = createRemotePane(getMainBufferSnapshot)
    session.replayDataCallback('image at 200', { snapshotSeq: 200 })
    await vi.advanceTimersByTimeAsync(100)
    if (pushed) {
      session.replayDataCallback('', { snapshotSeq: 195 })
    } else {
      session.markHiddenOutputRestoreNeeded()
      answer(0, { data: '\r\n', seq: 201 })
    }
    await vi.advanceTimersByTimeAsync(100)
    session.dataCallback('..... live', { seq: 205, rawLength: 10 })
    await vi.advanceTimersByTimeAsync(100)
    expect(writes.at(-1)).toBe('..... live')
  }
)

it('asks again when the answer to lost output holds no image', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  session.requestRemoteProgramRedraw = vi.fn()
  session.markHiddenOutputRestoreNeeded()
  for (let block = 1; block <= 6; block += 1) {
    session.dataCallback(String(block).repeat(100_000), {
      seq: block * 100_000,
      rawLength: 100_000
    })
  }
  answer(0, { data: '', seq: 600_000 })
  await vi.advanceTimersByTimeAsync(100)
  answer(1, { seq: 600_000 })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.at(-1)).toBe('frame')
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
