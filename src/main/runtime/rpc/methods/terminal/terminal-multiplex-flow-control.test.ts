import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TerminalStreamOpcode,
  decodeTerminalInputAck,
  decodeTerminalStreamText,
  encodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../../ipc/pty/delivery/pty-hidden-delivery-gate'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import { publishMultiplexInitialSnapshot } from './terminal-multiplex-initial-snapshot'
import type { TerminalMultiplexStream } from './terminal-stream-types'
import {
  connectionWithSixBytesOfCredit,
  frameText,
  isOutput
} from './terminal-multiplex-connection-fixture'

afterEach(() => {
  vi.useRealTimers()
  _resetHiddenRendererPtyDeliveryGateForTest()
})

it('keeps the final output through a late pause and drains on the next ACK', async () => {
  const { receive, events, open, exitWithTail } = connectionWithSixBytesOfCredit()
  const stream = await open(1)
  exitWithTail(stream)

  receive(stream, TerminalStreamOpcode.SetOutputPaused, { paused: true })
  receive(stream, TerminalStreamOpcode.Ack, { bytes: 6 })
  await Promise.resolve()
  expect(events).toEqual([
    [1, 'abcdef'],
    [1, 'tail'],
    { type: 'end', streamId: 1, verdict: 'exited' }
  ])
})

it('drains output held for a snapshot without publishing the late image after PTY exit', async () => {
  const { state, runtime, events, open, receive } = connectionWithSixBytesOfCredit()
  const stream = await open(1)
  stream.outputBatcher.push('abcdef')
  const snapshot = state.sendRequestedSnapshot(stream, { requestId: 7 })
  runtime.parts.ingestion.onPtyData(stream.ptyId, 'tail', Date.now())
  state.detachStream(1, 'exited')

  await snapshot
  receive(stream, TerminalStreamOpcode.Ack, { bytes: 6 })
  await Promise.resolve()
  expect(events).toEqual([
    [1, 'abcdef'],
    [1, 'tail'],
    { type: 'end', streamId: 1, verdict: 'exited' }
  ])
})

it('sends the final batch before end when another pane releases shared credit', async () => {
  const { state, events, open, receive } = connectionWithSixBytesOfCredit()
  const busy = await open(1)
  const exiting = await open(2)
  busy.outputBatcher.push('abcdef')
  busy.outputBatcher.flush()
  exiting.outputBatcher.push('tail')
  state.detachStream(2, 'exited')
  expect(events).toEqual([[1, 'abcdef']])

  receive(busy, TerminalStreamOpcode.Ack, { bytes: 6 })
  await Promise.resolve()
  expect(events).toEqual([
    [1, 'abcdef'],
    [2, 'tail'],
    { type: 'end', streamId: 2, verdict: 'exited' }
  ])
})

it('sends the final output and frees shared credit if the exiting peer never acknowledges', async () => {
  vi.useFakeTimers()
  const { events, open, exitWithTail } = connectionWithSixBytesOfCredit()
  const exiting = await open(1)
  const waiting = await open(2)
  exitWithTail(exiting)
  waiting.outputBatcher.push('next')
  waiting.outputBatcher.flush()
  expect(events).toEqual([[1, 'abcdef']])
  vi.runAllTimers()
  expect(events).toEqual([
    [1, 'abcdef'],
    [1, 'tail'],
    [2, 'next'],
    { type: 'end', streamId: 1, verdict: 'exited' }
  ])
})

const END = { type: 'end', streamId: 1, verdict: 'exited' }

function numberedLines(from: number, to: number): string {
  let text = ''
  for (let line = from; line < to; line++) {
    text += `${`line ${line} `.padEnd(98, '.')}\r\n`
  }
  return text
}

/** A stream whose PTY belongs to a daemon, which alone keeps the history. */
async function openDaemonStream(serializeProviderBuffer = async () => null) {
  const connection = connectionWithSixBytesOfCredit()
  const { state, runtime, events, open } = connection
  state.ackTotalWindowBytes = 2 * 1024 * 1024
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 100, rows: 24 }),
    canProvideAuthoritativeBufferSnapshot: () => true,
    serializeProviderBuffer
  })
  const stream = await open(1)
  const exit = () => {
    runtime.parts.exits.onPtyExit(stream.ptyId, 0)
    state.detachStream(1, 'exited')
  }
  const paint = async () => {
    const client = new HeadlessEmulator({ cols: 100, rows: 24, scrollback: 1000 })
    for (const event of events) {
      if (Array.isArray(event)) {
        await client.write(event[1])
      }
    }
    return client
  }
  return { ...connection, stream, exit, paint }
}

it.each([true, false])(
  'ends an overflowed stream with the final screen and scrollback, peer acknowledging: %s',
  async (acknowledges) => {
    const { runtime, receive, events, stream, exit, paint } = await openDaemonStream()
    const status = '\x1b[24;1HBUILD STATUS\x1b[1;23r\x1b[1;1H'
    runtime.parts.ingestion.onPtyData(stream.ptyId, numberedLines(0, 6_500), Date.now())
    // Sets up the screen inside the part the full queue drops.
    runtime.parts.ingestion.onPtyData(stream.ptyId, status, Date.now())
    runtime.parts.ingestion.onPtyData(stream.ptyId, numberedLines(6_500, 10_500), Date.now())
    exit()
    if (acknowledges) {
      receive(stream, TerminalStreamOpcode.Ack, { bytes: 512 * 1024 })
    }
    await vi.waitFor(() => expect(events).toContainEqual(END), { timeout: 3_000 })

    expect(events.filter((event) => !Array.isArray(event))).toEqual([END])
    expect(events.at(-1)).toEqual(END)
    const client = await paint()
    const screen = client.getVisibleLines()
    expect(screen[21]).toContain('line 10499 ')
    expect(screen[23]).toContain('BUILD STATUS')
    expect(client.getBufferTailLines(1_000).join('\n')).toContain('line 9600 ')
  }
)

it('waits for a busy host to finish the final screen, and only for a bounded time', async () => {
  vi.useFakeTimers()
  const { runtime, events, stream, exit } = await openDaemonStream()
  const screen = Promise.withResolvers<{ data: string; cols: number; rows: number }>()
  vi.spyOn(runtime.parts.screens, 'serializeMainTerminalBuffer').mockReturnValue(screen.promise)
  runtime.parts.ingestion.onPtyData(stream.ptyId, numberedLines(0, 10_500), Date.now())
  exit()
  await vi.advanceTimersByTimeAsync(3_000)
  expect(events).not.toContainEqual(END)
  screen.resolve({ data: 'FINAL SCREEN', cols: 100, rows: 24 })
  await vi.advanceTimersByTimeAsync(1_000)
  // CAN first, or the client would run a control string the exit cut off.
  expect(events.at(-2)).toEqual([1, expect.stringContaining('\x18\x1b[?2026l')])
  expect(events.at(-2)).toEqual([1, expect.stringContaining('FINAL SCREEN')])
  expect(events.at(-1)).toEqual(END)

  const stuck = await openDaemonStream()
  vi.spyOn(stuck.runtime.parts.screens, 'serializeMainTerminalBuffer').mockReturnValue(
    new Promise(() => {})
  )
  stuck.runtime.parts.ingestion.onPtyData(stuck.stream.ptyId, numberedLines(0, 10_500), Date.now())
  stuck.exit()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(stuck.events.at(-2)).toEqual([1, expect.stringContaining('line 10499 ')])
  expect(stuck.events.at(-1)).toEqual(END)
})

it('never paints a new process reusing the PTY ID into the exited stream', async () => {
  const { runtime, events, stream, exit, paint } = await openDaemonStream()
  runtime.parts.ingestion.onPtyData(stream.ptyId, numberedLines(0, 10_500), Date.now())
  exit()
  runtime.parts.ingestion.onPtyData(stream.ptyId, '\x1b[2J\x1b[Hnew shell', Date.now())
  await vi.waitFor(() => expect(events).toContainEqual(END), { timeout: 3_000 })
  const screen = (await paint()).getVisibleLines().join('\n')
  expect(screen).toContain('line 10499 ')
  expect(screen).not.toContain('new shell')
})

it('reports exited, not an error, when the PTY exits during an overflow recovery', async () => {
  const providerRead = Promise.withResolvers<null>()
  const { runtime, receive, events, stream, exit } = await openDaemonStream(
    () => providerRead.promise
  )
  runtime.parts.ingestion.onPtyData(stream.ptyId, numberedLines(0, 10_500), Date.now())
  stream.outputBatcher.flush()
  receive(stream, TerminalStreamOpcode.Ack, { bytes: 512 * 1024 })
  expect(stream.ackRecoverySnapshotInFlight).toBe(true)
  exit()
  providerRead.resolve(null)
  await vi.waitFor(() => expect(events).toContainEqual(END), { timeout: 3_000 })
  expect(events.filter((event) => !Array.isArray(event))).toEqual([END])
  expect(events.join()).toContain('line 10499 ')
})

it('sends every part of an overflowed tail without a sequence number', async () => {
  const { events, outputSeqs, stream, exit } = await openDaemonStream()
  stream.ackWindowBytes = 0
  stream.outputBatcher.push(numberedLines(0, 5_000), { seq: 500_000, rawLength: 500_000 })
  stream.outputBatcher.push('REWRITTEN', { seq: 500_020, rawLength: 20, transformed: true })
  exit()
  await vi.waitFor(() => expect(events).toContainEqual(END), { timeout: 3_000 })
  expect(events.join()).toContain('REWRITTEN')
  expect(new Set(outputSeqs)).toEqual(new Set([0]))
})

it.each(['first', 'second'])(
  'recovers the end of output that overflowed behind a snapshot, exiting during its %s read',
  async (exitDuring) => {
    let read = Promise.withResolvers<null>()
    const { state, runtime, events, stream, exit, paint } = await openDaemonStream(
      () => read.promise
    )
    const snapshot = state.sendRequestedSnapshot(stream, { requestId: 7 })
    runtime.parts.ingestion.onPtyData(stream.ptyId, numberedLines(0, 10_000), Date.now())
    if (exitDuring === 'second') {
      const firstRead = read
      read = Promise.withResolvers<null>()
      firstRead.resolve(null)
      await vi.waitFor(() => expect(stream.pendingOutput).toEqual([]))
    }
    runtime.parts.ingestion.onPtyData(stream.ptyId, numberedLines(10_000, 10_500), Date.now())
    exit()
    read.resolve(null)
    await snapshot
    await vi.waitFor(() => expect(events).toContainEqual(END), { timeout: 3_000 })

    expect(events.filter((event) => !Array.isArray(event))).toEqual([END])
    expect(events.at(-1)).toEqual(END)
    const client = await paint()
    expect(client.getVisibleLines()[22]).toContain('line 10499 ')
    expect(client.getBufferTailLines(1_000).join('\n')).toContain('line 10010 ')
  }
)

it('does not end a replacement stream when the previous drain completes', async () => {
  const { state, events, open, exitWithTail } = connectionWithSixBytesOfCredit()
  const exiting = await open(1)
  exitWithTail(exiting)
  state.acknowledgeOutput(exiting, 6)
  state.detachStream(1, null)
  const replacement = await open(1)
  replacement.outputBatcher.push('new')
  replacement.outputBatcher.flush()
  expect(events).toEqual([
    [1, 'abcdef'],
    [1, 'tail'],
    [1, 'new']
  ])
})

it.each(['Resize', 'ClaimViewport'] as const)(
  'does not restore a retired viewport from a queued %s during drain',
  async (opcode) => {
    const { receive, runtime, open, exitWithTail } = connectionWithSixBytesOfCredit()
    const stream = await open(1)
    const floor = runtime.parts.views.remoteDesktopFloor
    const prior = Promise.withResolvers<boolean>()
    stream.desktopClaimTail = prior.promise
    receive(stream, TerminalStreamOpcode[opcode], { cols: 120, rows: 30 })
    floor.clearPty(stream.ptyId)
    exitWithTail(stream)
    prior.resolve(true)
    await stream.desktopClaimTail
    const registered = floor.hasViewers(stream.ptyId)
    receive(stream, TerminalStreamOpcode.Ack, { bytes: 6 })
    await Promise.resolve()
    expect(registered).toBe(false)
    expect(floor.hasLayoutState(stream.ptyId)).toBe(false)
  }
)

it('keeps input retryable when a queued viewport claim outlives the PTY', async () => {
  const { state, open, receive, exitWithTail, inputAck } = connectionWithSixBytesOfCredit()
  const stream = await open(1)
  const prior = Promise.withResolvers<boolean>()
  stream.desktopClaimTail = prior.promise
  receive(stream, TerminalStreamOpcode.ClaimViewport, { cols: 120, rows: 30 })
  state.handleSlotFrame(stream, {
    streamId: 1,
    opcode: TerminalStreamOpcode.Input,
    seq: 1,
    payload: encodeTerminalStreamText('k')
  })
  await Promise.resolve()
  exitWithTail(stream)
  prior.resolve(true)
  const ack = await inputAck
  receive(stream, TerminalStreamOpcode.Ack, { bytes: 6 })
  expect([ack.seq, decodeTerminalInputAck(ack.payload)]).toEqual([0, 'resend'])
})

it('does not answer an undelivered query on a new PTY reusing the ID after exit', async () => {
  const { state, runtime, open } = connectionWithSixBytesOfCredit()
  const replies: string[] = []
  runtime.parts.ptyHost.setPtyController({
    write: (_id, data) => {
      replies.push(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 80, rows: 24 })
  })
  const stream = await open(1)
  const { ptyId } = stream
  markHiddenRendererPty(ptyId)
  stream.outputBatcher.push('abcdef')
  stream.outputBatcher.flush()
  runtime.parts.ingestion.onPtyData(ptyId, '\x1b[c', Date.now())
  runtime.parts.exits.onPtyExit(ptyId, 0)
  state.detachStream(1, 'exited')
  runtime.parts.ingestion.onPtyData(ptyId, 'new shell', Date.now())
  state.detachStream(1, null)
  await runtime.parts.screens.serializeMainTerminalBuffer(ptyId)
  expect(replies).toEqual([])
})

async function floodDuringSnapshotRequest({
  onSecondFlood,
  imageInFlight = false
}: {
  onSecondFlood?: (stream: TerminalMultiplexStream) => void
  imageInFlight?: boolean
} = {}) {
  const connection = connectionWithSixBytesOfCredit()
  const { state, runtime, receive } = connection
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await connection.open(1)
  stream.supportsOutputPauseDropNotice = true
  const { screens } = runtime.parts
  const serialize = screens.serializeAuthoritativeTerminalBuffer.bind(screens)
  const floods = [numberedLines(0, 3_000), `${numberedLines(3_000, 6_000)}THE END`]
  const captures = vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer')
  const imageTaken = Promise.withResolvers<void>()
  let recovery: Promise<void> | undefined
  if (imageInFlight) {
    runtime.parts.ingestion.onPtyData(stream.ptyId, 'before the flood', Date.now())
    captures.mockImplementationOnce(async (...args) => {
      const image = await serialize(...args)
      await imageTaken.promise
      return image
    })
    stream.ackPendingOutputOverflowed = true
    recovery = state.sendAckRecoverySnapshot(stream)
  }
  captures.mockImplementation(async (...args) => {
    const image = await serialize(...args)
    const flood = floods.shift()
    if (flood) {
      runtime.parts.ingestion.onPtyData(stream.ptyId, flood, Date.now())
      if (floods.length === 0) {
        onSecondFlood?.(stream)
      }
    }
    return image
  })
  const opcodes: TerminalStreamOpcode[] = []
  const { sendFrame } = state
  state.sendFrame = (streamId, opcode, ...rest) => {
    opcodes.push(opcode)
    return sendFrame(streamId, opcode, ...rest)
  }
  await state.sendRequestedSnapshot(stream, { requestId: 7 })
  imageTaken.resolve()
  await recovery
  receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  return { ...connection, opcodes }
}

it.each([
  ['a requested image was given up', false],
  ['an image taken before the drop was still on its way', true]
])('repaints the end of a flood dropped while %s', async (_when, imageInFlight) => {
  const { events } = await floodDuringSnapshotRequest({ imageInFlight })

  // The program is silent from here on, so no later output can carry the repaint.
  await vi.waitFor(() =>
    expect(events.some((event) => Array.isArray(event) && event[1].includes('THE END'))).toBe(true)
  )
})

it('tells a pane hidden meanwhile that the end of its flood was dropped', async () => {
  const { opcodes } = await floodDuringSnapshotRequest({
    onSecondFlood: (stream) => {
      stream.outputPaused = true
    }
  })

  // Without the notice the pane reveals the old screen and never asks for a new one.
  expect(opcodes).toContain(TerminalStreamOpcode.PausedOutputDropped)
})

describe.each([
  ['held', false],
  ['still on its way from the daemon', true]
])('a pushed image splits output that is %s', (_where, late) => {
  it.each([
    ['lines', numberedLines(0, 40), `${numberedLines(40, 45)}$ `],
    ['wide characters', '日本語 é\r\n日本', '語 ü\r\n$ '],
    ['an escape sequence', 'plain \x1b[3', '1mred\x1b[0m\r\n$ '],
    ['a surrogate pair', 'smile \ud83d', '\ude00\r\n$ '],
    ['a leading byte order mark', '\ufeffone\r\n', 'two\r\n$ ']
  ])('shows each part once around %s', async (_what, shown, rest) => {
    const connection = connectionWithSixBytesOfCredit()
    const { state, runtime, receive } = connection
    state.ackTotalWindowBytes = 8 * 1024 * 1024
    const stream = await connection.open(1)
    const viewer = new HeadlessEmulator({ cols: 80, rows: 24, scrollback: 1000 })
    const expected = new HeadlessEmulator({ cols: 80, rows: 24, scrollback: 1000 })
    let writes = Promise.resolve()
    let escapeTail = ''
    const { sendFrame } = state
    state.sendFrame = (streamId, opcode, payload, ...frame) => {
      const text = frameText(opcode, payload)
      if (opcode === TerminalStreamOpcode.SnapshotStart) {
        escapeTail = JSON.parse(text).pendingEscapeTailAnsi ?? ''
      } else if (opcode === TerminalStreamOpcode.SnapshotChunk) {
        writes = writes.then(() => viewer.write(text))
      } else if (opcode === TerminalStreamOpcode.SnapshotEnd) {
        writes = writes.then(() => viewer.write(escapeTail))
      } else if (isOutput(opcode)) {
        writes = writes.then(() => viewer.write(text))
      }
      return sendFrame(streamId, opcode, payload, ...frame)
    }
    const { screens } = runtime.parts
    const serialize = screens.serializeAuthoritativeTerminalBuffer.bind(screens)
    vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementationOnce(
      async (...args) => {
        if (late) {
          const daemon = new HeadlessEmulator({ cols: 80, rows: 24, scrollback: 1000 })
          await daemon.write(shown)
          const { snapshotAnsi, pendingEscapeTailAnsi } = daemon.getSnapshot()
          return {
            data: snapshotAnsi,
            pendingEscapeTailAnsi,
            cols: 80,
            rows: 24,
            seq: shown.length,
            source: 'headless'
          }
        }
        runtime.parts.ingestion.onPtyData(stream.ptyId, shown, Date.now())
        const image = await serialize(...args)
        runtime.parts.ingestion.onPtyData(stream.ptyId, rest, Date.now())
        return image
      }
    )
    stream.ackPendingOutputOverflowed = true
    await state.sendAckRecoverySnapshot(stream)
    if (late) {
      runtime.parts.ingestion.onPtyData(stream.ptyId, shown + rest, Date.now())
      stream.outputBatcher.flush()
    }
    receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
    await writes
    await expected.write(shown + rest)

    const screen = (emulator: HeadlessEmulator) =>
      emulator.getSnapshot({ scrollbackRows: 1000 }).snapshotAnsi
    expect(screen(viewer)).toBe(screen(expected))
  })
})

it.each([
  ['wholly', '$ '],
  ['partly', '']
])('still delivers a query in late output that a pushed image shows %s', async (_how, next) => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  markHiddenRendererPty(stream.ptyId)
  const shown = 'one\x1b[c'
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValueOnce({
    data: 'one',
    cols: 80,
    rows: 24,
    seq: shown.length,
    source: 'headless'
  })
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  events.length = 0
  if (next) {
    runtime.parts.ingestion.onPtyData(stream.ptyId, shown, Date.now())
  }
  runtime.parts.ingestion.onPtyData(stream.ptyId, next || `${shown}$ `, Date.now())
  stream.outputBatcher.flush()

  // The program waits for the viewer's one answer.
  expect(events).toEqual([
    [1, '\x1b[c'],
    [1, '$ ']
  ])
})

it('finishes the color a pushed image ends in when credit cut the query sent before it', async () => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  // Room for the query, not for the escape after it.
  state.ackTotalWindowBytes = 100
  const stream = await open(1)
  markHiddenRendererPty(stream.ptyId)
  const parts = ['one\x1b[c', '\x1b[3']
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValueOnce({
    data: 'one',
    pendingEscapeTailAnsi: '\x1b[3',
    cols: 80,
    rows: 24,
    seq: parts.join('').length,
    source: 'headless'
  })
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  events.length = 0
  for (const data of [...parts, '1mred']) {
    runtime.parts.ingestion.onPtyData(stream.ptyId, data, Date.now())
    stream.outputBatcher.flush()
  }
  for (let ack = 0; ack < 5; ack += 1) {
    receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  }

  const sent = events.map((event) => (Array.isArray(event) ? event[1] : '')).join('')
  expect(sent.endsWith('\x1b[31mred')).toBe(true)
})

it.each([
  ['nothing waits', 8 * 1024 * 1024, 'abcdef\x1b[5n<requested image><recovery image>\x1b[c'],
  ['older output waits', 6, 'abcdef<requested image><recovery image>\x1b[5n\x1b[c']
])(
  'hands back queries dropped behind a requested image once, in order, while %s',
  async (_when, window, sent) => {
    const { state, runtime, open, receive } = connectionWithSixBytesOfCredit()
    state.ackTotalWindowBytes = window
    const stream = await open(1)
    markHiddenRendererPty(stream.ptyId)
    const print = (text: string) =>
      runtime.parts.ingestion.onPtyData(stream.ptyId, text, Date.now())
    let output = ''
    const { sendFrame } = state
    state.sendFrame = (streamId, opcode, payload, ...rest) => {
      if (isOutput(opcode)) {
        output += frameText(opcode, payload)
      } else if (opcode === TerminalStreamOpcode.SnapshotStart) {
        const { requestId } = JSON.parse(decodeTerminalStreamText(payload!))
        output += requestId ? '<requested image>' : '<recovery image>'
      }
      return sendFrame(streamId, opcode, payload, ...rest)
    }
    print('abcdef')
    stream.outputBatcher.flush()
    print('\x1b[5n')
    const { screens } = runtime.parts
    const serialize = screens.serializeAuthoritativeTerminalBuffer.bind(screens)
    const duringReads = [`\x1b[c${numberedLines(0, 5_000)}`, 'kept \x1b[5n']
    vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
      async (...args) => {
        const image = await serialize(...args)
        print(duringReads.shift() ?? '')
        return image
      }
    )
    await state.sendRequestedSnapshot(stream, { requestId: 7 })
    print('later \x1b[c')
    stream.outputBatcher.flush()
    state.ackTotalWindowBytes = 8 * 1024 * 1024
    await vi.waitFor(() => {
      receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
      expect(output.split('\x1b[')).toHaveLength(5)
    })

    expect(duringReads).toEqual([])
    // Output behind the lost block waits for the image that shows it.
    expect(output).toBe(`${sent}\x1b[5n\x1b[c`)
  }
)

/** What the app takes in: not what an untagged image shows, nor the first frame after a gap, for which it asks for a new image. */
function readAsApp(
  { state }: ReturnType<typeof connectionWithSixBytesOfCredit>,
  stream: TerminalMultiplexStream
) {
  const taken = { output: '', askedForImage: false, sawGap: false }
  let imageSeq = 0
  let expectedSeq = 0
  const { sendFrame } = state
  state.sendFrame = (streamId, opcode, payload, seq) => {
    const text = frameText(opcode, payload)
    if (opcode === TerminalStreamOpcode.SnapshotStart) {
      imageSeq = expectedSeq = JSON.parse(text).seq
      taken.askedForImage = false
    } else if (isOutput(opcode) && !seq) {
      taken.output += text
    } else if (isOutput(opcode) && seq! > imageSeq) {
      if (seq! - text.length > expectedSeq && !taken.askedForImage) {
        taken.askedForImage = taken.sawGap = true
        queueMicrotask(() => void state.sendRequestedSnapshot(stream, {}))
      } else {
        taken.output += text
        expectedSeq = seq!
      }
    }
    return sendFrame(streamId, opcode, payload, seq)
  }
  return taken
}

it('hands back queries and bells in queued output that the viewer drops after asking for a new image', async () => {
  const connection = connectionWithSixBytesOfCredit()
  const { state, runtime, open, receive } = connection
  const stream = await open(1)
  const taken = readAsApp(connection, stream)
  markHiddenRendererPty(stream.ptyId)
  const print = (text: string) => {
    runtime.parts.ingestion.onPtyData(stream.ptyId, text, Date.now())
    stream.outputBatcher.flush()
  }
  print('abcdef')
  print('\x1b[5n')
  print('more\x1b[c\x07')
  await state.sendRequestedSnapshot(stream, {})
  print('later')
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  while (stream.ackInFlightBytes > 0) {
    receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  }

  expect(taken.output).toBe('abcdef\x18\x1b^\x1b\\\x07\x1b[5n\x1b[clater')
})

it('sends nothing past output dropped while a recovery image was on its way, and hands back its queries', async () => {
  // Every frame holds some, so the one after the gap does too.
  const queries = Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? '\x1b[5n' : '\x1b[c'))
  const connection = connectionWithSixBytesOfCredit()
  const { state, runtime, open, receive } = connection
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const taken = readAsApp(connection, stream)
  markHiddenRendererPty(stream.ptyId)
  runtime.parts.ingestion.onPtyData(stream.ptyId, '$ ', Date.now())
  stream.outputBatcher.flush()
  const { screens } = runtime.parts
  const serialize = screens.serializeAuthoritativeTerminalBuffer.bind(screens)
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockImplementationOnce(
    async (...args) => {
      const image = await serialize(...args)
      const flood = queries.map((query, i) => `${query}${numberedLines(i * 100, (i + 1) * 100)}`)
      runtime.parts.ingestion.onPtyData(stream.ptyId, flood.join(''), Date.now())
      return image
    }
  )
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
  await vi.waitFor(() => expect(stream.ackPendingOutputOverflowed).toBe(false))

  expect(taken.sawGap).toBe(false)
  const taking = taken.output.split('\x1b[').slice(1)
  expect(taking.map((text) => (text.startsWith('5n') ? '\x1b[5n' : '\x1b[c'))).toEqual(queries)
})

// On a reconnect during a flood the daemon's screen already shows output that has yet to reach this process.
describe.each([
  ['a block it shows', 'two\r\n', '', ['two\r\n', 'three\r\n']],
  ['the start of a word', 'Do you tr', '', ['Do you trust this?', ' yes']],
  ['the start of a color', '\x1b[1mDo', '\x1b[3', ['\x1b[1mDo\x1b[31m you', ' trust']],
  ['half of a character', 'smile ', '\ud83d', ['smile \ud83d\ude00', ' é']]
])('when the first image already shows %s', (_what, drawnBefore, half, blocks) => {
  const shown = drawnBefore + half
  async function reconnect(readsCoveredOutput: boolean) {
    const { state, events, readText, runtime, open } = connectionWithSixBytesOfCredit()
    state.ackTotalWindowBytes = 8 * 1024 * 1024
    const stream = await open(1)
    stream.readsCoveredOutput = readsCoveredOutput
    stream.buffering = true
    const { ingestion, queries, records, screens } = runtime.parts
    vi.spyOn(records, 'resolveLiveLeafForHandle').mockReturnValue({ ptyId: stream.ptyId })
    vi.spyOn(queries, 'readTerminal').mockResolvedValue({
      handle: stream.terminal,
      status: 'running',
      tail: [],
      truncated: false,
      nextCursor: null
    })
    ingestion.onPtyData(stream.ptyId, 'one\r\n', Date.now())
    vi.spyOn(screens, 'serializeTerminalBuffer').mockResolvedValue({
      data: `one\r\n${shown}`,
      cols: 80,
      rows: 24,
      seq: 5 + shown.length,
      source: 'headless'
    })
    await publishMultiplexInitialSnapshot(state, { streamId: 1, terminal: stream.terminal }, stream)
    events.length = 0
    readText.length = 0
    for (const block of blocks) {
      ingestion.onPtyData(stream.ptyId, block, Date.now())
      stream.outputBatcher.flush()
    }
    const drawn = events.map((event) => (Array.isArray(event) ? event[1] : '')).join('')
    return { drawn, readText }
  }

  it('draws only the rest, and gives text detectors the blocks as they came', async () => {
    const { drawn, readText } = await reconnect(true)

    // Half a color or character cannot be on the screen yet.
    expect(drawn.replace('\x18\x1b^\x1b\\', '')).toBe(blocks.join('').slice(drawnBefore.length))
    // The prompt of a starting agent can be in here; without it an older Codex never gets its draft.
    expect(readText).toEqual(blocks)
  })

  it('sends all of it to an app that could not read what was left out', async () => {
    const { drawn, readText } = await reconnect(false)

    expect(drawn).toBe(blocks.join(''))
    expect(readText).toEqual(blocks)
  })
})

it('hands back a mode query between the mode changes around it when an image shows them all', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  markHiddenRendererPty(stream.ptyId)
  const output = '\x1b[?2004h\x1b[?2004$p\x1b[?2004l'
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValueOnce({
    data: 'one',
    cols: 80,
    rows: 24,
    seq: output.length,
    source: 'headless'
  })
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  events.length = 0
  runtime.parts.ingestion.onPtyData(stream.ptyId, output, Date.now())
  stream.outputBatcher.flush()

  const sent = events.map((event) => (Array.isArray(event) ? event[1] : '')).join('')
  expect(sent.replaceAll('\x18\x1b^\x1b\\', '')).toBe(output)
})

it('does not repaint with an image older than the one the viewer has', async () => {
  const { state, events, runtime, open } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const captured = Promise.withResolvers<void>()
  const image = (data: string, seq: number) =>
    ({ data, cols: 80, rows: 24, seq, source: 'headless' }) as const
  runtime.parts.ingestion.onPtyData(stream.ptyId, 'old new', Date.now())
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer')
    .mockImplementationOnce(async () => {
      await captured.promise
      return image('old', 3)
    })
    .mockResolvedValueOnce(image('old new', 7))
  stream.ackPendingOutputOverflowed = true
  const recovery = state.sendAckRecoverySnapshot(stream)
  await state.sendRequestedSnapshot(stream, {})
  captured.resolve()
  await recovery

  // The app skips output up to its last image, so 'new' would be gone.
  expect(events.filter((event) => Array.isArray(event) && event[1].startsWith('old'))).toEqual([
    [1, 'old new']
  ])
})

// The image was taken at 500, but the server lost the connection after 300; the lost 200 never arrive.
it.each([
  ['reattaches to it', { value: 520, generation: 'continued', connection: 2 }],
  ['starts another', { value: 0, generation: 'reset', connection: 2 }]
] as const)('draws new output after the server loses its daemon and %s', async (_how, attached) => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 8 * 1024 * 1024
  const stream = await open(1)
  const { ingestion, output, screens } = runtime.parts
  screens.synchronizePtyOutputSequenceFromProvider(stream.ptyId, {
    value: 0,
    generation: 'reset',
    connection: 1
  })
  ingestion.onPtyData(stream.ptyId, 'x'.repeat(300), Date.now())
  stream.outputBatcher.flush()
  receive(stream, TerminalStreamOpcode.Ack, { bytes: 300 })
  vi.spyOn(screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValueOnce({
    data: 'x'.repeat(500),
    cols: 80,
    rows: 24,
    seq: 500,
    source: 'headless'
  })
  stream.ackPendingOutputOverflowed = true
  await state.sendAckRecoverySnapshot(stream)
  output.outputSequences.noteEndpointLoss(stream.ptyId, 1)
  screens.synchronizePtyOutputSequenceFromProvider(stream.ptyId, attached, 300)
  const seqs: unknown[] = []
  const { sendFrame } = state
  state.sendFrame = (id, opcode, payload, ...rest) => {
    if (opcode === TerminalStreamOpcode.SnapshotStart) {
      seqs.push(JSON.parse(decodeTerminalStreamText(payload!)).seq)
    }
    return sendFrame(id, opcode, payload, ...rest)
  }
  events.length = 0
  ingestion.onPtyData(stream.ptyId, 'NEW OUTPUT', Date.now())
  stream.outputBatcher.flush()

  await vi.waitFor(() => expect(JSON.stringify(events)).toContain('NEW OUTPUT'))
  // The app ignores output up to its last image's position, so it needs an image in the new numbering.
  expect(seqs).toEqual([310])
})

it.each([
  ['bells', '\x07'],
  ['titles full of zeros', `\x1b]0;${'\0'.repeat(190_000)}\x07`]
])('goes on after a flood of %s that the viewer was too slow for', async (_what, text) => {
  const { state, events, runtime, open, receive } = connectionWithSixBytesOfCredit()
  state.ackTotalWindowBytes = 2 * 1024 * 1024
  const stream = await open(1)
  let seq = 0
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
    async () => ({ data: 'image', cols: 80, rows: 24, seq, source: 'headless' })
  )
  const print = (output: string): void => {
    seq += output.length
    runtime.parts.ingestion.onPtyData(stream.ptyId, output, Date.now())
    stream.outputBatcher.flush()
  }
  const flood = text.repeat(Math.ceil(1_200_000 / text.length))
  for (let start = 0; start < flood.length; start += 40_000) {
    print(flood.slice(start, start + 40_000))
  }
  for (let round = 0; round < 20; round++) {
    receive(stream, TerminalStreamOpcode.Ack, { bytes: stream.ackInFlightBytes })
    await vi.dynamicImportSettled()
  }
  print('\x07$ ready')

  expect(JSON.stringify(events.at(-1))).toContain('$ ready')
})
