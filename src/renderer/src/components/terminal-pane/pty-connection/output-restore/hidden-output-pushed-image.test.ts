import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST_REPLAY_REATTACH_RESET } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { createPtyOutputProcessor } from '../../pty-transport/output/pty-output-processor'
import { createRemotePane, createSnapshotRequests } from './hidden-output-restore-pane-fixture'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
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
  ['output outruns the first repaint', [1, 7]]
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

it('shows live output while a long flood outruns every image, and closes the gap after it', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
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
  for (const request of [0, 1]) {
    answer(request, { seq: (request + 1) * 200_000 })
    deliver(3)
    await vi.advanceTimersByTimeAsync(60)
  }
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(2)
  expect(writes.at(-1)).toContain('j')
  await vi.advanceTimersByTimeAsync(2_000)
  answer(2, { seq: block * 200_000 })
  await vi.advanceTimersByTimeAsync(60)
  expect(writes.at(-1)).toBe('frame')
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(3)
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
  ['goes on from an image the host pushed', true, 200, 0, [' live'], 1, ''],
  ['cuts what an older host sends across its own image', true, 195, 0, [' live'], 1],
  ['cuts it too when the pane never asked for an image', false, 195, 0, [' live'], 0],
  ['repaints when it cannot tell where to cut', false, 195, 3, [], 1]
])('%s', async (_name, asked, start, stripped, shown, repaints, pendingEscapeTailAnsi?: string) => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  if (asked) {
    session.markHiddenOutputRestoreNeeded()
    answer(0)
    await vi.advanceTimersByTimeAsync(100)
  }
  session.replayDataCallback('image at 200', { snapshotSeq: 200, pendingEscapeTailAnsi })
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

const CLIPBOARD = '\x1b]52;c;aGk=\x07'
it('repaints when an older host does not tell what its image ends in', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session, writes } = createRemotePane(getMainBufferSnapshot)
  const processor = createPtyOutputProcessor({})
  const callbacks = { onData: session.dataCallback, onReplayData: session.replayDataCallback }
  processor.processData('one', callbacks, {}, { seq: 3, rawLength: 3 })
  processor.processData('one two', callbacks, { replayingBufferedData: true, snapshotSeq: 10 })
  await vi.advanceTimersByTimeAsync(100)
  processor.processData(`1mred${CLIPBOARD}`, callbacks, {}, { seq: 27, rawLength: 17 })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes).toEqual(['one', 'one two'])
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  answer(0, { seq: 27 })
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe(`\x18\x1b^\x1b\\${CLIPBOARD}`)
})

it.each([
  ['before anything follows the image', [], 'new output from 0'],
  ['after more output', [['more', 14]], 'new output from 0']
] as const)(
  'writes output whole when a stream restarts its numbers %s',
  async (_when, before, output) => {
    const { session, writes } = createRemotePane(async () => null)
    session.dataCallback('0123456789', { seq: 10, rawLength: 10 })
    session.replayDataCallback('image at 10', { snapshotSeq: 10 })
    await vi.advanceTimersByTimeAsync(100)
    for (const [data, seq] of before) {
      session.dataCallback(data, { seq, rawLength: data.length })
    }
    expect(session.restoredSnapshot.pushedImageReaches(0)).toBe(true)
    session.dataCallback(output, { seq: output.length, rawLength: output.length })
    expect(writes.at(-1)).toBe(output)
    expect(session.restoredSnapshot.pushedImageReaches(0)).toBe(false)
  }
)

it('does not write into the escape of an image when the output that ends it was dropped', async () => {
  const { session, writes } = createRemotePane(async () => null)
  const ptyId = session.transport.getPtyId()
  session.replayDataCallback('one', { snapshotSeq: 100, pendingEscapeTailAnsi: '\x1b]0;ti' })
  session.dataCallback('tle\x07,', { seq: 105, rawLength: 5 })
  for (let block = 2; block <= 1100; block += 1) {
    session.dataCallback('text,', { seq: 100 + block * 5, rawLength: 5 })
  }
  session.transport.getPtyId = () => null
  session.handledExitPtyId = ptyId
  session.writeAbandonedRestoreGap = () => writes.push('gap-reset')
  await vi.advanceTimersByTimeAsync(100)
  expect(writes[writes.indexOf('text,') - 1]).toBe('gap-reset')
})

it('goes on in the color that a repaint of a running stream ends in', async () => {
  const { session } = createRemotePane(async () => null)
  const epilogues: string[] = []
  session.chooseReattachReplayReset = () => POST_REPLAY_REATTACH_RESET
  session.writeReplayEpilogue = async (reset) => {
    epilogues.push(reset)
  }
  for (const seq of [3, 6]) {
    session.replayDataCallback('\x1b[31mone', { snapshotSeq: seq })
    await vi.advanceTimersByTimeAsync(100)
  }
  expect(epilogues.map((reset) => reset.includes('\x1b[0m'))).toEqual([true, false])
})
