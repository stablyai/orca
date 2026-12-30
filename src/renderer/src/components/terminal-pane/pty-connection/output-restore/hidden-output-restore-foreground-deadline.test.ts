import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { restorePtyModelsAfterPortReplacement } from '../../pty-transport/delivery/pty-model-restore-channel'
import { bindModelRestoreNeededSubscription } from '../output/model-restore-needed-subscription'
import { HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS } from './hidden-output-restore-limits'
import {
  createRemotePane,
  createRevealedPane,
  createSnapshotRequests,
  LOCAL_PTY
} from './hidden-output-restore-pane-fixture'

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
  session.replayDataCallback('image at 299', { snapshotSeq: 299, pendingEscapeTailAnsi: '' })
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
  session.replayDataCallback('image at 300', { snapshotSeq: 300, pendingEscapeTailAnsi: '' })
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

it.each([
  ['waited for a newer image that the pane asked for', 'queued', '\x1b[3'],
  ['came after a newer image that the pane asked for', 'late', '\x1b[3'],
  ['waited for a newer image that ends in no escape', 'queued', ''],
  ['waited for a newer image that the host pushed', 'pushed', '\x1b[3'],
  ['follows the image it came for', 'own', '']
])(
  'leaves the terminal where the image on screen ends when a title %s',
  async (_how, when, tail) => {
    let answer = (_snapshot: unknown): void => {}
    const { session } = createRemotePane(() => new Promise((resolve) => (answer = resolve)))
    let written = ''
    session.writePtyOutputToXterm = (data) => {
      written += data
    }
    const sent = '\x18\x1b^\x1b\\\x1b]0;busy\x07\x1b]0;id'
    const sendTitle = () =>
      session.dataCallback(sent, { rawLength: sent.length, coveredOutput: 'text' })
    session.replayDataCallback('old', { snapshotSeq: 50, pendingEscapeTailAnsi: '\x1b]0;id' })
    if (when !== 'pushed') {
      await vi.advanceTimersByTimeAsync(10)
    }
    if (when === 'queued' || when === 'late') {
      session.markHiddenOutputRestoreNeeded()
      if (when === 'queued') {
        sendTitle()
      }
      answer({ data: 'new', cols: 80, rows: 24, seq: 100, pendingEscapeTailAnsi: tail })
      await vi.advanceTimersByTimeAsync(100)
    }
    if (when !== 'queued') {
      sendTitle()
    }
    if (when === 'pushed') {
      session.replayDataCallback('new', { snapshotSeq: 100, pendingEscapeTailAnsi: tail })
    }
    await vi.advanceTimersByTimeAsync(100)
    const leave = '\x18\x1b^\x1b\\'
    expect(written).toBe(when === 'own' ? sent : `${leave}${sent}${leave}${tail}`)
    // The program goes on, so the escape of that image is behind it.
    session.dataCallback('live', { seq: 104, rawLength: 4 })
    written = ''
    sendTitle()
    expect(written).toBe(sent)
  }
)
