import { describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import { OrcaRuntimeService } from '../../../orca-runtime'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import type { TerminalReplyQuerySequence } from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import {
  createRendererParityTerminal,
  visibleRows,
  visibleRowStyles,
  writeToTerminal
} from '#shared/terminal/replay/testing/terminal-restore-parity-fixture'
import { createTerminalOutputCredit } from './terminal-output-credit'
import { buildResumeGapChunk } from './terminal-stream-replay'
import { TerminalStreamResumeLedger } from './terminal-stream-resume-ledger'
import { PtyEscapeTails } from '../../../terminal/output/pty-escape-tails'
import { UnreadTerminalOutput } from '#shared/terminal/output/unread-terminal-output'
import { TerminalPublishedOutputRing } from '../../../terminal/output/terminal-published-output-ring'
import { sendTerminalCreditRecoverySnapshot } from './terminal-subscribe-recovery-snapshot'
import {
  publishTerminalSubscribeBinarySnapshot,
  pushLiveOutput
} from './terminal-subscribe-binary-snapshot'
import type { TerminalOutputChunk } from './terminal-stream-types'
import type {
  TerminalSubscribeBinaryState,
  TerminalSubscriptionArgs
} from './terminal-subscribe-types'
import type { TerminalSubscriptionRegistration } from './terminal-subscription-registration'

// A PTY read ended inside an SGR: the model parsed `\x1b[38;2;200;`, the next chunk carries the rest.
const BEFORE_CUT = '$ claude\r\n\x1b[38;2;200;'
const AFTER_CUT = '30;30mError\x1b[0m'

type PhonePublication = {
  /** Another viewer had the server keep `beforeCut` before the phone came back. */
  cameBack?: boolean
  /** The server saw nothing of `beforeCut`. */
  reattached?: boolean
  /** Bytes the model parsed before the snapshot; its seq is their length. */
  beforeCut?: string
  /** Live bytes the phone receives once the stream is live. */
  afterCut?: string
  creditRecovery?: { skippedUnits: number }
  pendingQuery?: TerminalReplyQuerySequence
  /** Output buffered while the snapshot was taken. */
  pendingOutput?: TerminalOutputChunk[]
  /** Output from this position on that reaches the server only once the stream is live. */
  lateFrom?: number
  /** More queries came with it than the server keeps. */
  lateQueriesOverflow?: boolean
  /** Arrives right before the other late output. */
  lateFirst?: { data: string; rawLength: number }
  /** Other clients of this subscription are not sent the escape their image ends in. */
  isMobile?: boolean
}

function queryAt(data: string, startSeq: number): TerminalReplyQuerySequence {
  return { data, startSeq, endSeq: startSeq + data.length }
}

function registrationFixture(): TerminalSubscriptionRegistration {
  return {
    released: false,
    ptyExited: false,
    signal: new AbortController().signal,
    setTeardown: () => {},
    releaseOnPtyExit: () => {},
    publishFirstScreen: (publish) => publish(),
    addMobilePresence: async () => {},
    release: () => {},
    releaseSilently: () => {}
  }
}

/** Publishes a phone snapshot from a real headless model that parsed `beforeCut`; returns what the phone writes, in order. */
async function publishToPhone({
  beforeCut = BEFORE_CUT,
  afterCut = AFTER_CUT,
  pendingQuery,
  creditRecovery,
  pendingOutput = [],
  lateFrom,
  lateQueriesOverflow = false,
  lateFirst,
  isMobile = true,
  reattached = false,
  cameBack = false
}: PhonePublication = {}): Promise<string[]> {
  const model = new HeadlessEmulator({ cols: 30, rows: 4 })
  await model.write(beforeCut)
  const snapshot = model.getSnapshot({ scrollbackRows: 0 })
  const escapeStart = beforeCut.lastIndexOf('\x1b')
  expect(snapshot.pendingEscapeTailAnsi).toBe(
    escapeStart === -1 || beforeCut.includes('\x07') ? undefined : beforeCut.slice(escapeStart)
  )
  const snapshotChunks: string[] = []
  const live: string[] = []
  const everything = beforeCut + afterCut
  let received = reattached ? beforeCut.length : 0
  const reader = { settledSeq: received }
  const escapeTails = new PtyEscapeTails()
  const unreadOutput = new UnreadTerminalOutput('', received, () => 0)
  unreadOutput.readers.add(reader)
  const receive = (end: number): void => {
    if (end > received) {
      const data = everything.slice(received, end)
      unreadOutput.append(data, { seq: end, rawLength: data.length }, escapeTails.advance('', data))
      received = end
    }
  }
  receive(lateFrom ?? beforeCut.length)
  reader.settledSeq = cameBack ? received : reader.settledSeq
  const state: TerminalSubscribeBinaryState = {
    streamId: 1,
    remoteDesktopSubscriptionKey: 'remote-desktop-1',
    closed: false,
    buffering: true,
    pendingRemoteDesktopViewport: null,
    lastResizeCols: undefined,
    resizeGeneration: 0,
    pendingOutput,
    pendingOutputBytes: pendingOutput.reduce((total, chunk) => total + chunk.bytes, 0),
    pendingOutputOverflowed: false,
    unreadOutput: { reader, output: unreadOutput, release: () => {} },
    receivedSeq: () => received,
    pendingQuerySequences: pendingQuery && lateFrom === undefined ? [pendingQuery] : [],
    // Too many queries while the snapshot was taken must not silence the late ones.
    pendingQueryOverflowed: lateFrom !== undefined,
    lateRendererReadyPromise: null,
    abortRendererMountWait: () => {},
    outputBatcher: {
      push: (data) => live.push(data),
      flush: () => {},
      setCadence: () => {},
      dispose: () => {}
    },
    unsubscribeResize: () => {},
    unsubscribeFit: () => {},
    registeredRemoteDesktopDriver: false,
    displayMode: 'auto',
    streamClosed: new Promise(() => {}),
    sendFrame: (opcode, payload) => {
      if (opcode === TerminalStreamOpcode.SnapshotChunk && payload) {
        snapshotChunks.push(decodeTerminalStreamText(payload))
      }
    }
  }
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime.parts.screens, 'serializeTerminalBuffer').mockResolvedValue({
    data: snapshot.rehydrateSequences + snapshot.snapshotAnsi,
    scrollbackAnsi: snapshot.scrollbackAnsi,
    pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi,
    cols: snapshot.cols,
    rows: snapshot.rows,
    seq: beforeCut.length,
    source: 'headless'
  })
  const args: TerminalSubscriptionArgs = {
    params: { terminal: 'terminal-1' },
    runtime,
    registration: registrationFixture(),
    sendBinary: () => true,
    registerBinaryStreamHandler: undefined,
    emit: () => {},
    ptyId: 'pty-1',
    clientId: undefined,
    viewer: { deviceId: undefined, followsHostRespawn: false },
    pairedDeviceId: undefined,
    isMobile,
    supportsDesktopViewportClaims: false,
    supportsWriteUnavailable: false,
    missingHeadlessStateBeforeMobileFit: false,
    rendererMountRequestedBeforePty: false,
    serializerGenerationBeforeMobileFit: 0
  }
  model.dispose()
  if (creditRecovery) {
    let sent: ReturnType<typeof sendTerminalCreditRecoverySnapshot> | undefined
    const output = createTerminalOutputCredit({
      send: (data) => live.push(data),
      sendRecoverySnapshot: () => {
        sent = sendTerminalCreditRecoverySnapshot(args, state)
        return sent
      }
    })
    // Fill the phone's credit so the recovery replaces the following held output.
    const flood = 'x'.repeat(1024 * 1024)
    output.deliver(flood)
    live.length = 0
    output.deliver(beforeCut, { seq: beforeCut.length, rawLength: beforeCut.length })
    output.recoverHeldOutput()
    output.acknowledge(flood.length)
    await sent
    output.deliver(afterCut, {
      seq: beforeCut.length + creditRecovery.skippedUnits + afterCut.length,
      rawLength: afterCut.length
    })
    output.dispose()
  } else {
    await publishTerminalSubscribeBinarySnapshot(args, state, null)
    if (lateFrom === undefined) {
      live.push(afterCut)
    } else {
      const data = everything.slice(lateFrom)
      const seq = everything.length
      state.pendingQuerySequences.push(...(pendingQuery ? [pendingQuery] : []))
      state.pendingQueryOverflowed = lateQueriesOverflow
      const numbering = runtime.parts.output.outputSequences.numberingOf(args.ptyId)
      if (lateFirst) {
        const meta = { seq: lateFrom, rawLength: lateFirst.rawLength, transformed: true }
        pushLiveOutput(state, numbering, { data: lateFirst.data, bytes: 0, meta })
      }
      receive(seq)
      pushLiveOutput(state, numbering, { data, bytes: 0, meta: { seq, rawLength: data.length } })
    }
  }
  // The phone resets its xterm and writes `ESC[0m` + the snapshot, then live output.
  return [`\x1b[0m${snapshotChunks.join('')}`, ...live]
}

async function writePhone(phoneWrites: string[]): Promise<{
  phone: ReturnType<typeof createRendererParityTerminal>
  cursorReplies: number
  replies: string[]
}> {
  const phone = createRendererParityTerminal({ cols: 30, rows: 4 })
  const replies: string[] = []
  phone.terminal.onData((data) => replies.push(data))
  for (const data of phoneWrites) {
    await writeToTerminal(phone.terminal, data)
  }
  return { phone, replies, cursorReplies: replies.filter((data) => data.endsWith('R')).length }
}

function receivedGap(before: string, data: string): string {
  const ring = new TerminalPublishedOutputRing(0, () => ({ cols: 30, rows: 4 }))
  const ledger = new TerminalStreamResumeLedger('phone', ring)
  ledger.anchor(0)
  const first = { data: before, rawLength: before.length, seq: before.length, transformed: false }
  ring.append(first)
  const units = [...ledger.outputFrames(before, first)].reduce(
    (n, frame) => n + frame.displayLength,
    0
  )
  const seq = before.length + data.length
  ring.append({ data, rawLength: data.length, seq, transformed: false })
  const gap = ledger.readGap(units, seq)!
  return buildResumeGapChunk(gap.output, gap.before)!.data
}

async function expectPhoneMatchesDesktop(
  phone: ReturnType<typeof createRendererParityTerminal>,
  desktopBytes = BEFORE_CUT + AFTER_CUT
): Promise<void> {
  const desktop = createRendererParityTerminal({ cols: 30, rows: 4 })
  await writeToTerminal(desktop.terminal, desktopBytes)
  expect(visibleRows(phone.terminal)).toEqual(visibleRows(desktop.terminal))
  expect(visibleRowStyles(phone.terminal)).toEqual(visibleRowStyles(desktop.terminal))
}

describe('phone terminal snapshot cut inside an escape', () => {
  it.each([
    ['nothing new', 'one\r\ntwo\r\n', '', true],
    ['another line', 'one\r\ntwo\r\n', 'three', true],
    ['the end of a color', BEFORE_CUT, AFTER_CUT, true],
    ['the end of a color to a client that is no phone', BEFORE_CUT, AFTER_CUT, false]
  ])(
    'draws output once when the snapshot was ahead of it, and it adds %s',
    async (_what, beforeCut, afterCut, isMobile) => {
      const pendingQuery = queryAt('\x1b[6n', 5)
      const { phone, cursorReplies } = await writePhone(
        await publishToPhone({ beforeCut, afterCut, lateFrom: 5, pendingQuery, isMobile })
      )
      await expectPhoneMatchesDesktop(phone, beforeCut + afterCut)
      expect(cursorReplies).toBe(1)
    }
  )

  it.each([
    ['a query the daemon saved', { data: '\x1b[6n', rawLength: 0 }],
    ['output that was all taken out', { data: '', rawLength: 5 }]
  ])('still draws late output once after %s', async (_what, lateFirst) => {
    const { phone, cursorReplies } = await writePhone(
      await publishToPhone({
        beforeCut: 'one\r\ntwo\r\n',
        afterCut: 'three',
        lateFrom: 5,
        lateFirst
      })
    )
    await expectPhoneMatchesDesktop(phone, 'one\r\ntwo\r\nthree')
    expect(cursorReplies).toBe(lateFirst.data ? 1 : 0)
  })

  it('replays the queries it kept of a burst that was too long', async () => {
    const { cursorReplies } = await writePhone(
      await publishToPhone({
        beforeCut: 'one\r\ntwo\r\n',
        afterCut: '',
        lateFrom: 5,
        pendingQuery: queryAt('\x1b[6n', 5),
        lateQueriesOverflow: true
      })
    )
    expect(cursorReplies).toBe(1)
  })

  it.each([
    ['all of', 'one\r\n\x1b]52;c;aGk=\x07two', ' three'],
    ['the start of', 'one\r\n\x1b]52;c;aG', 'k=\x07two three']
  ])(
    'writes the clipboard once when the snapshot was ahead of %s that output',
    async (_part, beforeCut, afterCut) => {
      const phone = createRendererParityTerminal({ cols: 30, rows: 4 })
      const copied: string[] = []
      phone.terminal.parser.registerOscHandler(52, (data) => {
        copied.push(data)
        return true
      })
      for (const data of await publishToPhone({ beforeCut, afterCut, lateFrom: 5 })) {
        await writeToTerminal(phone.terminal, data)
      }
      expect(copied).toEqual(['c;aGk='])
      expect(visibleRows(phone.terminal)[1]).toBe('two three')
    }
  )

  it('lets the next live chunk finish the escape instead of printing it', async () => {
    const { phone } = await writePhone(await publishToPhone())
    expect(visibleRows(phone.terminal)[1]).toBe('Error')
    await expectPhoneMatchesDesktop(phone)
  })

  it('finishes an escape that began before the server reattached', async () => {
    const { phone } = await writePhone(
      await publishToPhone({ reattached: true, lateFrom: BEFORE_CUT.length })
    )
    expect(visibleRows(phone.terminal)[1]).toBe('Error')
    await expectPhoneMatchesDesktop(phone)
  })

  it.each([
    ['ran it before it came back', true, []],
    ['got none of it', false, ['\x1bP1$r0m\x1b\\']]
  ])(
    'runs a string that is cut in its ending once when the phone %s',
    async (_which, cameBack, answers) => {
      const beforeCut = '\x1bP$qm\x1b'
      const { phone, replies } = await writePhone(
        await publishToPhone({
          beforeCut,
          afterCut: '\\done',
          lateFrom: beforeCut.length,
          cameBack
        })
      )
      expect(visibleRows(phone.terminal)[0]).toBe('done')
      expect(replies).toEqual(answers)
    }
  )

  it('recovers a held query once before completing the interrupted color on a phone', async () => {
    const beforeCut = '\x1b[6n$ claude\r\n\x1b[38;2;200;'
    const { phone, cursorReplies } = await writePhone(
      await publishToPhone({ beforeCut, creditRecovery: { skippedUnits: 0 } })
    )
    expect(cursorReplies).toBe(1)
    expect(visibleRows(phone.terminal)[1]).toBe('Error')
    expect(phone.terminal.buffer.active.getLine(1)?.getCell(0)?.getFgColor()).toBe(0xc81e1e)
  })

  it.each(['\x18', '\x1a'])(
    'does not replay text between a canceled DCS (%j) and a later ST',
    async (cancel) => {
      const beforeCut = `\x1bP$qm${cancel}HELLO\x1b]2;title\x1b\\\x1b[3`
      const { phone, replies } = await writePhone(
        await publishToPhone({ beforeCut, afterCut: '1m!', creditRecovery: { skippedUnits: 0 } })
      )
      expect(visibleRows(phone.terminal)[0]).toBe('HELLO!')
      expect(replies).toEqual([])
    }
  )

  it.each([
    ['\x1bP$qm\x1b', '\\done'],
    ['\x90$q', 'm\x9cdone']
  ])('answers a DCS split at %j exactly once', async (beforeCut, afterCut) => {
    const { phone, replies } = await writePhone(
      await publishToPhone({ beforeCut, afterCut, creditRecovery: { skippedUnits: 0 } })
    )
    expect(visibleRows(phone.terminal)[0]).toBe('done')
    expect(replies).toEqual(['\x1bP1$r0m\x1b\\'])
  })

  it('keeps a split eight-bit title out of the recovered screen', async () => {
    const { phone } = await writePhone(
      await publishToPhone({
        beforeCut: '\x9d2;ti',
        afterCut: 'tle\x07done',
        creditRecovery: { skippedUnits: 0 }
      })
    )
    expect(visibleRows(phone.terminal)[0]).toBe('done')
  })

  it.each([
    ['', '\x1bP$qm\x1b[6nHELLO\x1b\\'],
    ['\x1bPfoo', '\x1b[6nHELLO'],
    ['\x1b]2;title', '\x9b6nHELLO']
  ])('keeps the terminator when removing a query after %j on resume', async (before, data) => {
    const gap = buildResumeGapChunk([
      { data, seq: before.length + data.length, rawLength: data.length, transformed: false }
    ])
    const { phone, replies } = await writePhone([before, gap!.data])
    expect(visibleRows(phone.terminal)[0]).toBe('HELLO')
    expect(replies).toEqual([])
  })

  it.each([
    ['\x1bP$qm', '\x1b[6nHELLO', 0],
    ['\x1bP0$qm', '\x1b[6nHELLO', 0],
    ['\x1bP\uFEFF$qm', '\x1b[\uFEFF6nHELLO', 0],
    ['\x1b[0', '6;1nHELLO', 0],
    ['\x1b[6', 'nHELLO', 0],
    // The ring evicts this whole append but still covers the gap after its receipt.
    [`${'\x00'.repeat(65_533)}\x1b[6`, 'nHELLO', 0],
    ['\x9d11;?', '\x1b[5nHELLO', 0],
    ['\x1b\nP\x7f$qm', '\x1b[6nHELLO', 1],
    ['\x1b[6', '\nnHELLO', 1]
  ])('does not answer a retained query again on resume (case %#)', async (before, data, row) => {
    const missed = receivedGap(before, data)
    const { phone, replies } = await writePhone([before, missed])
    expect(visibleRows(phone.terminal)[row]).toBe('HELLO')
    expect(replies).toEqual([])
  })

  it('keeps only the command ID when a clipboard payload starts after a split OSC ID', () => {
    const ring = new TerminalPublishedOutputRing(3, () => ({ cols: 30, rows: 4 }))
    const ledger = new TerminalStreamResumeLedger('phone', ring)
    ledger.anchor(3, '\x1b]5')
    const data = '2;c;Zml4dHVyZQ=='
    const chunk = { data, rawLength: data.length, seq: 19, transformed: false }
    ring.append(chunk)
    const frames = [...ledger.outputFrames(data, chunk)]
    expect(ledger.readGap(frames[0]!.displayLength, 19)?.before).toBe('\x1b]52;')
  })

  it('keeps mounted history when a second disconnect cuts a filtered replay', () => {
    const ring = new TerminalPublishedOutputRing(3, () => ({ cols: 30, rows: 4 }))
    const ledger = new TerminalStreamResumeLedger('phone', ring)
    ledger.anchor(3, '\x1b[6')
    const data = `n${'x'.repeat(49_151)}x\x1b[5`
    const chunk = { data, rawLength: data.length, seq: 49_159, transformed: false }
    ring.append(chunk)
    const missed = buildResumeGapChunk([chunk], '\x1b[6')!
    const frames = [...ledger.outputFrames(missed.data, missed.meta)]
    expect(frames.map((frame) => frame.displayLength)).toEqual([49_152, 4])
    expect(ledger.readGap(49_152, 49_159)).toMatchObject({
      before: '\x1b[5',
      continuation: 'x\x1b[5',
      output: []
    })
  })

  it('keeps the final palette set without repeating the report in an oversized OSC', async () => {
    const before = `\x1b]4;${'1;#aaa;'.repeat(1200)}1;#123456;1;?`
    const missed = receivedGap(before, '\x1b[6nHELLO')
    const phone = createRendererParityTerminal({ cols: 30, rows: 4 })
    const palette: string[] = []
    phone.terminal.parser.registerOscHandler(4, (body) => {
      palette.push(body)
      return true
    })
    await writeToTerminal(phone.terminal, before)
    await writeToTerminal(phone.terminal, missed)
    expect(palette).toEqual(['1;#123456;1;'])
    expect(visibleRows(phone.terminal)[0]).toBe('HELLO')
    phone.terminal.dispose()
  })

  it('keeps text visible after a gap that could have contained a title terminator', async () => {
    const { phone } = await writePhone(
      await publishToPhone({
        beforeCut: '$ ls\r\n\x1b]2;title',
        afterCut: 'hello',
        creditRecovery: { skippedUnits: 1 }
      })
    )
    expect(visibleRows(phone.terminal)[1]).toBe('hello')
  })

  it.each(['overlap', 'trim', 'same cut'])(
    'replays a subscription before its split withdrawal across two snapshots (%s)',
    async (scenario) => {
      const before = 'covered\x1b[?2031h\x1b[?2031'
      const burst = scenario === 'trim' ? 'a'.repeat(256 * 1024) : ''
      const cut = { seq: before.length, escapeTail: '\x1b[?2031' }
      const first = Promise.resolve(cut)
      const second = Promise.resolve(
        scenario === 'same cut' ? cut : { seq: before.length + 1 + burst.length }
      )
      const snapshots = [first, second]
      const writes: string[] = []
      const output = createTerminalOutputCredit({
        send: (data) => writes.push(data),
        sendRecoverySnapshot: () => snapshots.shift()!
      })
      const flood = 'x'.repeat(1024 * 1024)
      output.deliver(flood)
      writes.length = 0
      output.deliver(before, { seq: before.length, rawLength: before.length })
      output.recoverHeldOutput()
      output.acknowledge(flood.length)
      const withdraw = (): void => output.deliver('l', { seq: before.length + 1, rawLength: 1 })
      if (scenario !== 'same cut') {
        withdraw()
      }
      if (burst) {
        output.deliver(burst, { seq: before.length + 1 + burst.length, rawLength: burst.length })
      }
      output.recoverHeldOutput()
      await first
      await second
      if (scenario === 'same cut') {
        withdraw()
      }
      output.dispose()
      expect(writes.join('')).toBe('\x1b[?2031h\x1b[?2031l')
    }
  )

  it('lets a buffered chunk that crosses the snapshot finish the cut query', async () => {
    const beforeCut = '$ ls\r\n\x1b[6'
    const startSeq = beforeCut.length - 3
    const crossing = '\x1b[6nok'
    const { phone, cursorReplies } = await writePhone(
      await publishToPhone({
        beforeCut,
        afterCut: '',
        pendingQuery: queryAt('\x1b[6n', startSeq),
        pendingOutput: [
          {
            data: crossing,
            bytes: crossing.length,
            meta: { seq: startSeq + crossing.length, rawLength: crossing.length }
          }
        ]
      })
    )
    expect(cursorReplies).toBe(1)
    await expectPhoneMatchesDesktop(phone, `${beforeCut}nok`)
  })
})
