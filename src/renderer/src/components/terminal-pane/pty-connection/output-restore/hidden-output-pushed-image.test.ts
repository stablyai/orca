import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST_REPLAY_REATTACH_RESET } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { createPtyOutputProcessor } from '../../pty-transport/output/pty-output-processor'
import { bindWritePtyOutputToXterm } from '../output/write-pty-output-to-xterm'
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

it.each([['\x1b]8;;https://exa'], [undefined]])(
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
      `\x18\x1b^\x1b\\\x1b]52;c;aGk=\x07${pendingEscapeTailAnsi || '\x1b]8;;https://exa'}`
    )
  }
)

it.each([
  ['\x1b[', '31mred'],
  ['\x1b]7;file://h/a\x1b', '\\text']
])(
  'finishes the escape %j that an older host left out of the image it pushed',
  async (start, rest) => {
    const { session } = createRemotePane(async () => null)
    let written = ''
    session.writePtyOutputToXterm = (data) => {
      written += data
    }
    const [output, snapshotSeq] = [`abc${start}${rest}`, 3 + start.length]
    session.replayDataCallback('abc', { snapshotSeq })
    await vi.advanceTimersByTimeAsync(100)
    session.dataCallback(output, { seq: output.length, rawLength: output.length })
    expect(written).toBe(start + rest)
  }
)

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

it('does not run the escape of an image with a query that an older host sends behind it', async () => {
  const { session } = createRemotePane(async () => null)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  session.replayDataCallback('one', { snapshotSeq: 10, pendingEscapeTailAnsi: '\x1b[3' })
  await vi.advanceTimersByTimeAsync(100)
  session.dataCallback('\x1b[c', {})
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe('\x18\x1b[c')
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

const CLIPBOARD = '\x1b]52;c;aGk=\x07'
it.each([
  ['the older one ends in an escape', '\x1b[3', ''],
  ['it ends in an escape itself', '', '\x1b[3'],
  ['the older one came without the escape it ends in', undefined, '']
])(
  'leaves the terminal where a newer requested image ends when %s',
  async (_when, pushedTail, requestedTail) => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session } = createRemotePane(getMainBufferSnapshot)
    let written = ''
    session.writePtyOutputToXterm = (data) => {
      written += data
    }
    session.markHiddenOutputRestoreNeeded()
    const output = `one${CLIPBOARD}${pushedTail ?? '\x1b[3'}`
    session.dataCallback(output, { seq: output.length, rawLength: output.length })
    session.replayDataCallback('one', {
      snapshotSeq: output.length,
      ...(pushedTail ? { pendingEscapeTailAnsi: pushedTail } : {})
    })
    await vi.advanceTimersByTimeAsync(10)
    expect(written).toBe('')
    answer(0, { seq: 100, pendingEscapeTailAnsi: requestedTail })
    await vi.advanceTimersByTimeAsync(100)
    expect(written).toBe(`\x18\x1b^\x1b\\${CLIPBOARD}${requestedTail}`)
  }
)

it('stays in the escape of an image when the image shows a status report that waited', async () => {
  const { session } = createRemotePane(async () => null)
  let written = ''
  bindWritePtyOutputToXterm(session)
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  const processor = createPtyOutputProcessor({})
  let seq = 0
  session.replayDataCallback('', { snapshotSeq: 0 })
  for (const block of [STATUS, `${CLIPBOARD}\x1b]52`]) {
    seq += block.length
    processor.processData(block, { onData: session.dataCallback }, undefined, {
      seq,
      rawLength: block.length
    })
  }
  session.replayDataCallback('one', { snapshotSeq: seq, pendingEscapeTailAnsi: '\x1b]52' })
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe(`\x18\x1b^\x1b\\${CLIPBOARD}\x1b]52`)
})

it('answers a query that an image shows when its block also held a status report', async () => {
  const { session } = createRemotePane(async () => null)
  const reply = vi.fn()
  Object.assign(session, {
    terminalCapabilityRepliesDisposable: { replyPrimaryDeviceAttributesQuery: reply }
  })
  const covered = `${STATUS}\x1b[c`
  const output = `${covered}more`
  session.replayDataCallback('one', { snapshotSeq: covered.length })
  createPtyOutputProcessor({}).processData(output, { onData: session.dataCallback }, undefined, {
    seq: output.length,
    rawLength: output.length
  })
  await vi.advanceTimersByTimeAsync(100)
  expect(reply).toHaveBeenCalledTimes(1)
})

it.each([
  ['', '\u{1f600}next'],
  [STATUS, `${STATUS}\u{1f600}next`]
])('keeps a character whole that an image ends inside (%j)', async (before, output) => {
  const { session, writes } = createRemotePane(async () => null)
  session.replayDataCallback('one', { snapshotSeq: before.length + 1 })
  await vi.advanceTimersByTimeAsync(100)
  createPtyOutputProcessor({}).processData(output, { onData: session.dataCallback }, undefined, {
    seq: output.length,
    rawLength: output.length
  })
  await vi.advanceTimersByTimeAsync(100)
  expect(writes.at(-1)).toBe('\u{1f600}next')
})

it('writes the clipboard once when the write goes on behind the next image', async () => {
  const { session } = createRemotePane(async () => null)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  const [first, second] = ['one\x1b]52;c;', 'aGk=\x07']
  session.replayDataCallback('', { snapshotSeq: 0 })
  session.dataCallback(first, { seq: first.length, rawLength: first.length })
  session.replayDataCallback('one', { snapshotSeq: first.length })
  await vi.advanceTimersByTimeAsync(100)
  written = ''
  const end = first.length + second.length
  session.replayDataCallback('', { snapshotSeq: 0 })
  session.dataCallback(second, { seq: end, rawLength: second.length })
  session.replayDataCallback('one', { snapshotSeq: end })
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe(`\x18\x1b^\x1b\\${CLIPBOARD}`)
})

it('shows no part of a status report that an older host cut across its image', async () => {
  const { session } = createRemotePane(async () => null)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  session.serializeHiddenOutputSnapshot = () => new Promise(() => {})
  session.markHiddenOutputRestoreNeeded()
  const processor = createPtyOutputProcessor({})
  let seq = 0
  const deliver = (block: string): void => {
    seq += block.length
    processor.processData(block, { onData: session.dataCallback }, undefined, {
      seq,
      rawLength: block.length
    })
  }
  deliver('one\x1b]9999;{"st')
  deliver('ate"')
  processor.processData(
    'one',
    { onReplayData: session.replayDataCallback },
    { replayingBufferedData: true, snapshotSeq: seq + 3 }
  )
  deliver(':"working"}\x07text')
  const ptyId = session.transport.getPtyId()
  session.transport.getPtyId = () => null
  session.handledExitPtyId = ptyId
  session.writeHeldOutputOfEndedPty(ptyId ?? '')
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe('\x18text')
})

it('makes no clipboard write from output on both sides of a gap', async () => {
  const { session } = createRemotePane(async () => null)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  const [before, after] = ['one\x1b]52;c;aG', 'text\x07']
  const end = before.length + 10 + after.length
  session.replayDataCallback('', { snapshotSeq: 0 })
  session.dataCallback(before, { seq: before.length, rawLength: before.length })
  session.dataCallback(after, { seq: end, rawLength: after.length })
  session.replayDataCallback('one', { snapshotSeq: end })
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe('')
})

it('does not write into the escape of an image when the output that ends it was dropped', async () => {
  const { session, writes } = createRemotePane(async () => null)
  const ptyId = session.transport.getPtyId()
  session.replayDataCallback('one', { snapshotSeq: 100, pendingEscapeTailAnsi: '\x1b]0;ti' })
  for (let block = 1; block <= 1100; block += 1) {
    session.dataCallback('text,', { seq: 100 + block * 5, rawLength: 5 })
  }
  session.transport.getPtyId = () => null
  session.handledExitPtyId = ptyId
  session.writeAbandonedRestoreGap = () => writes.push('gap-reset')
  await vi.advanceTimersByTimeAsync(100)
  expect(writes[writes.indexOf('text,') - 1]).toBe('gap-reset')
})

it('goes on inside a large clipboard write that an image ends in', async () => {
  const { session } = createRemotePane(async () => null)
  const ptyId = session.transport.getPtyId()
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  const start = `\x1b]52;c;${'a'.repeat(5000)}`
  const output = `${start}bbbb\x07${STATUS}done`
  session.replayDataCallback('one', { snapshotSeq: start.length })
  createPtyOutputProcessor({}).processData(output, { onData: session.dataCallback }, undefined, {
    seq: output.length,
    rawLength: output.length
  })
  session.transport.getPtyId = () => null
  session.handledExitPtyId = ptyId
  await vi.advanceTimersByTimeAsync(100)
  expect(written).not.toContain('\x18bbbb')
  expect(written.endsWith('bbbb\x07done')).toBe(true)
})

it.each(['', '\x1b'])(
  'cuts output that began with a held back escape, and ends in %j',
  async (escape) => {
    const [first, second] = ['one\x1b', `[0mtwo${CLIPBOARD}${escape}`]
    const end = first.length + second.length
    const getImage = vi.fn(async () => ({ data: 'image', cols: 80, rows: 24, seq: end }))
    getImage.mockResolvedValueOnce({ data: 'image', cols: 80, rows: 24, seq: first.length + 5 })
    const { session } = createRemotePane(getImage)
    let written = ''
    session.writePtyOutputToXterm = (data) => {
      written += data
    }
    const processor = createPtyOutputProcessor({})
    const deliver = (block: string, seq: number): void =>
      processor.processData(block, { onData: session.dataCallback }, undefined, {
        seq,
        rawLength: block.length
      })
    deliver(first, first.length)
    written = ''
    session.markHiddenOutputRestoreNeeded()
    deliver(second, end)
    await vi.advanceTimersByTimeAsync(100)
    expect(written).toBe(`o${CLIPBOARD}`)
  }
)

it('answers a query behind an image when the reader held its first character back', async () => {
  const { session } = createRemotePane(async () => null)
  const reply = vi.fn()
  Object.assign(session, {
    terminalCapabilityRepliesDisposable: { replyPrimaryDeviceAttributesQuery: reply }
  })
  const query = '[ctext'
  session.replayDataCallback('', { snapshotSeq: 0 })
  session.dataCallback('\x1b[ctext', {
    seq: 1 + query.length,
    rawLength: query.length,
    unstrippedData: `\x1b${query}`
  })
  session.replayDataCallback('one', { snapshotSeq: 1 + query.length })
  await vi.advanceTimersByTimeAsync(100)
  expect(reply).toHaveBeenCalledTimes(1)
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

it.each([false, true])(
  'keeps the clipboard writes behind an image that the pane asked for (given up: %j)',
  async (isGivenUp) => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session } = createRemotePane(getMainBufferSnapshot)
    let written = ''
    session.writePtyOutputToXterm = (data) => {
      written += data
    }
    const [first, second] = ['one', `two\x1b]11;#000000\x07${CLIPBOARD}`]
    const end = first.length + second.length
    session.markHiddenOutputRestoreNeeded()
    session.dataCallback(first + second, { seq: end, rawLength: end })
    session.replayDataCallback(first, { snapshotSeq: first.length })
    if (isGivenUp) {
      await vi.advanceTimersByTimeAsync(10)
      Object.assign(session.pane.terminal, { write: () => {} })
    }
    answer(0, { seq: end + 10 })
    if (isGivenUp) {
      await vi.advanceTimersByTimeAsync(10)
      expect(written).toBe('')
      expect(session.hiddenRestore.replayingSnapshot).not.toBeNull()
      session.abandonHiddenOutputRestoreAndDrainPendingForeground(
        session.transport.getPtyId() ?? '',
        {
          quiet: true,
          preserveReplayState: true
        }
      )
    }
    await vi.advanceTimersByTimeAsync(100)
    expect(written.replaceAll('\x18\x1b^\x1b\\', '')).toBe(CLIPBOARD)
  }
)

it.each([false, true])(
  'writes what is behind two images in the order it came (goes on past the second: %j)',
  async (goesOn) => {
    const { getMainBufferSnapshot, answer } = createSnapshotRequests()
    const { session } = createRemotePane(getMainBufferSnapshot)
    const reply = vi.fn()
    Object.assign(session, {
      terminalCapabilityRepliesDisposable: { replyPrimaryDeviceAttributesQuery: reply }
    })
    let written = ''
    session.writePtyOutputToXterm = (data) => {
      written += data
    }
    const [first, second] = [`${CLIPBOARD}\x1b[c`, '\x1b]52;c;bmV3\x07']
    const end = first.length + second.length
    session.markHiddenOutputRestoreNeeded()
    session.dataCallback(first, { seq: first.length, rawLength: first.length })
    session.replayDataCallback('one', { snapshotSeq: first.length })
    const rest = goesOn ? 'more' : ''
    session.dataCallback(second + rest, {
      seq: end + rest.length,
      rawLength: second.length + rest.length
    })
    session.replayDataCallback('two', { snapshotSeq: end })
    await vi.advanceTimersByTimeAsync(100)
    answer(0, { seq: end })
    await vi.advanceTimersByTimeAsync(100)
    expect(written.replaceAll('\x18\x1b^\x1b\\', '')).toBe(`${CLIPBOARD}${second}${rest}`)
    expect(reply).toHaveBeenCalledTimes(1)
  }
)

it('finishes a clipboard write that began before the output an image replaces', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session } = createRemotePane(getMainBufferSnapshot)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  const processor = createPtyOutputProcessor({})
  const [first, second] = ['one\x1b]52;c;', 'aGk=\x07two']
  const end = first.length + second.length
  const callbacks = { onData: session.dataCallback }
  processor.processData(first, callbacks, {}, { seq: first.length, rawLength: first.length })
  session.markHiddenOutputRestoreNeeded()
  processor.processData(second, callbacks, {}, { seq: end, rawLength: second.length })
  answer(0, { seq: end })
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe(`${first}\x18\x1b^\x1b\\${CLIPBOARD}`)
})
