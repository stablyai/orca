import { describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import { OrcaRuntimeService } from '../../../orca-runtime'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamJson,
  decodeTerminalStreamText
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import type { TerminalReplyQuerySequence } from '../../../../../shared/terminal/protocol/queries/terminal-reply-query-scan'
import {
  createRendererParityTerminal,
  visibleRows,
  visibleRowStyles,
  writeToTerminal
} from '../../../../../shared/terminal/replay/testing/terminal-restore-parity-fixture'
import { createTerminalOutputCredit } from './terminal-output-credit'
import { buildResumeGapChunk } from './terminal-stream-replay'
import { TerminalStreamResumeLedger } from './terminal-stream-resume-ledger'
import { TerminalPublishedOutputRing } from '../../../terminal/output/terminal-published-output-ring'
import { sendTerminalCreditRecoverySnapshot } from './terminal-subscribe-recovery-snapshot'
import { publishTerminalSubscribeBinarySnapshot } from './terminal-subscribe-binary-snapshot'
import { installMultiplexFlowControl } from './terminal-multiplex-flow-control'
import { installMultiplexSlotFrames } from './terminal-multiplex-slot-frames'
import {
  serializeBudgetedMobileSnapshot,
  serializeBudgetedRequestedSnapshot
} from './terminal-snapshot-publication'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import type { TerminalMultiplexStream, TerminalOutputChunk } from './terminal-stream-types'
import type {
  TerminalSubscribeBinaryState,
  TerminalSubscriptionArgs
} from './terminal-subscribe-types'
import type { TerminalSubscriptionRegistration } from './terminal-subscription-registration'

// A PTY read ended inside an SGR: the model parsed `\x1b[38;2;200;`, the next chunk carries the rest.
const BEFORE_CUT = '$ claude\r\n\x1b[38;2;200;'
const AFTER_CUT = '30;30mError\x1b[0m'

type PhonePublication = {
  /** Bytes the model parsed before the snapshot; its seq is their length. */
  beforeCut?: string
  /** Live bytes the phone receives once the stream is live. */
  afterCut?: string
  creditRecovery?: { skippedUnits: number }
  pendingQuery?: TerminalReplyQuerySequence
  /** Output buffered while the snapshot was taken. */
  pendingOutput?: TerminalOutputChunk[]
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
  pendingOutput = []
}: PhonePublication = {}): Promise<string[]> {
  const model = new HeadlessEmulator({ cols: 30, rows: 4 })
  await model.write(beforeCut)
  const snapshot = model.getSnapshot({ scrollbackRows: 0 })
  const escapeStart = beforeCut.lastIndexOf('\x1b')
  expect(snapshot.pendingEscapeTailAnsi).toBe(
    escapeStart === -1 ? undefined : beforeCut.slice(escapeStart)
  )
  const snapshotChunks: string[] = []
  const live: string[] = []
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
    pendingQuerySequences: pendingQuery ? [pendingQuery] : [],
    pendingQueryOverflowed: false,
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
    isMobile: true,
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
    live.push(afterCut)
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
  it('lets the next live chunk finish the escape instead of printing it', async () => {
    const { phone } = await writePhone(await publishToPhone())
    expect(visibleRows(phone.terminal)[1]).toBe('Error')
    await expectPhoneMatchesDesktop(phone)
  })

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

describe('alt-screen snapshot budgeting and tagged pending output ordering', () => {
  it('drops oversized scrollbackAnsi at zero rows for alternate-screen snapshots', async () => {
    const oversizedScrollback = 'h'.repeat(2 * 1024 * 1024 + 64)
    const runtime = new OrcaRuntimeService()
    vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockResolvedValue({
      data: '\x1b[?1049hscreen',
      scrollbackAnsi: oversizedScrollback,
      alternateScreen: true,
      cols: 80,
      rows: 24,
      seq: 12,
      source: 'headless'
    })
    const requested = await serializeBudgetedRequestedSnapshot(runtime.parts.screens, 'pty-1', 100)
    expect(requested?.data).toBe('\x1b[?1049hscreen')
    expect(requested?.truncatedByByteBudget).toBe(true)
    expect(requested?.droppedScrollbackAnsi).toBe(true)

    vi.spyOn(runtime.parts.screens, 'serializeTerminalBuffer').mockResolvedValue({
      data: '\x1b[?1049hscreen',
      scrollbackAnsi: oversizedScrollback,
      alternateScreen: true,
      cols: 80,
      rows: 24,
      seq: 12,
      source: 'headless'
    })
    const mobile = await serializeBudgetedMobileSnapshot(runtime.parts.screens, 'pty-1', {
      bytes: 1024,
      streamId: 1,
      frame: { kind: 'scrollback', displayMode: 'auto', truncated: false }
    })
    expect(mobile?.data).toBe('\x1b[?1049hscreen')
    expect(mobile?.truncatedByByteBudget).toBe(true)
  })

  it('flushes seq-covered pendingOutput before tagged SnapshotStart and newer output after SnapshotEnd', async () => {
    const events: string[] = []
    const batched: string[] = []
    let releaseSnapshot!: () => void
    const snapshotGate = new Promise<void>((resolve) => {
      releaseSnapshot = resolve
    })
    const runtime = new OrcaRuntimeService()
    vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
      async () => {
        await snapshotGate
        return {
          data: 'FRAME',
          cols: 80,
          rows: 24,
          seq: 10,
          source: 'headless'
        }
      }
    )
    vi.spyOn(runtime.parts.ptyHost, 'getTerminalSize').mockReturnValue({ cols: 80, rows: 24 })
    vi.spyOn(runtime.parts.views, 'getMobileDisplayMode').mockReturnValue('desktop')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stream exercises only the fields touched by sendRequestedSnapshot.
    const stream = {
      streamId: 7,
      ptyId: 'pty-1',
      isMobile: false,
      buffering: false,
      pendingOutput: [],
      pendingOutputBytes: 0,
      pendingOutputOverflowed: false,
      outputBatcher: {
        push: (data: string) => {
          batched.push(data)
        },
        flush: () => {
          for (const data of batched.splice(0)) {
            events.push(`live:${data}`)
          }
        },
        setCadence: () => {},
        dispose: () => {}
      }
    } as unknown as TerminalMultiplexStream
    const streams = new Map([[stream.streamId, stream]])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test connection exercises only the fields touched by installMultiplexSlotFrames.
    const state = {
      runtime,
      streams,
      sendFrame: (_streamId: number, opcode: TerminalStreamOpcode) => {
        if (opcode === TerminalStreamOpcode.SnapshotStart) {
          events.push('snapshot:start')
        } else if (opcode === TerminalStreamOpcode.SnapshotEnd) {
          events.push('snapshot:end')
        }
        return true
      },
      sendStreamError: (_streamId: number, message: string) => {
        throw new Error(message)
      }
    } as unknown as TerminalMultiplexConnection
    installMultiplexSlotFrames(state)

    const sendPromise = state.sendRequestedSnapshot(stream, { requestId: 42 })
    stream.pendingOutput.push(
      { data: 'covered', bytes: 7, meta: { seq: 10, rawLength: 7 } },
      { data: 'newer', bytes: 5, meta: { seq: 15, rawLength: 5 } }
    )
    stream.pendingOutputBytes = 12
    releaseSnapshot()
    await sendPromise

    expect(events).toEqual(['live:covered', 'snapshot:start', 'snapshot:end', 'live:newer'])
  })

  it('keeps queued output and history obligation pending when zero-row alt fallback drops scrollbackAnsi', async () => {
    const oversizedScrollback = 'h'.repeat(2 * 1024 * 1024 + 64)
    let altScreen = true
    let serializeCalls = 0
    const metas: (Record<string, unknown> | null)[] = []
    const runtime = new OrcaRuntimeService()
    vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
      async () => {
        serializeCalls += 1
        return altScreen
          ? {
              data: '\x1b[?1049hscreen',
              scrollbackAnsi: oversizedScrollback,
              alternateScreen: true,
              cols: 80,
              rows: 24,
              seq: 100,
              source: 'headless'
            }
          : {
              data: 'normal+history',
              alternateScreen: false,
              cols: 80,
              rows: 24,
              seq: 100,
              source: 'headless'
            }
      }
    )
    vi.spyOn(runtime.parts.views, 'getMobileDisplayMode').mockReturnValue('desktop')
    vi.spyOn(runtime.parts.screens, 'isTerminalAlternateScreen').mockImplementation(() => altScreen)
    const coveredChunk = { bytes: new Uint8Array([65]), seq: 100 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stream exercises only the fields touched by sendAckRecoverySnapshot and flushAckPendingOutput.
    const stream = {
      streamId: 9,
      ptyId: 'pty-1',
      ackOutput: true,
      ackInFlightBytes: 0,
      ackWindowBytes: 64 * 1024,
      outputPaused: false,
      ackPendingOutput: [coveredChunk],
      ackPendingOutputBytes: 1,
      ackPendingOutputOverflowed: true,
      ackRecoverySnapshotInFlight: false,
      ackRecoveryAwaitedBytes: 0,
      ackPendingHoldbackBytes: 0,
      ackRecoveryHistoryOwed: false,
      ackRecoveryHistoryDeferred: false,
      yieldedQueries: [],
      outputBatcher: { flush: () => {}, push: () => {}, setCadence: () => {}, dispose: () => {} }
    } as unknown as TerminalMultiplexStream
    const streams = new Map([[stream.streamId, stream]])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test connection exercises only the fields touched by installMultiplexFlowControl.
    const state = {
      runtime,
      streams,
      closed: false,
      ackTotalInFlightBytes: 0,
      ackTotalWindowBytes: 64 * 1024,
      ackTotalHoldbackBytes: 0,
      ackFlushCursorStreamId: 0,
      linkEstimate: { enabled: false },
      canSendAckGatedOutput: () => false,
      sendAckGatedOutput: () => false,
      sendFrame: (
        _streamId: number,
        opcode: TerminalStreamOpcode,
        payload?: Uint8Array<ArrayBufferLike>
      ) => {
        if (opcode === TerminalStreamOpcode.SnapshotStart && payload) {
          metas.push(decodeTerminalStreamJson<Record<string, unknown>>(payload))
        }
        return true
      },
      sendStreamError: (_streamId: number, message: string) => {
        throw new Error(message)
      },
      detachStream: (_streamId: number, verdict: string | null) => {
        throw new Error(`unexpected detach: ${verdict}`)
      }
    } as unknown as TerminalMultiplexConnection
    installMultiplexFlowControl(state)

    await state.sendAckRecoverySnapshot(stream)
    expect(metas[0]?.droppedScrollbackAnsi).toBe(true)
    expect(metas[0]?.scrollbackRows).toBe(0)
    expect(stream.ackPendingOutput).toEqual([coveredChunk])
    expect(stream.ackPendingOutputOverflowed).toBe(false)
    expect(stream.ackRecoveryHistoryOwed).toBe(true)
    expect(stream.ackRecoveryHistoryDeferred).toBe(true)

    const callsAfterDrop = serializeCalls
    stream.ackPendingOutput = []
    stream.ackPendingOutputBytes = 0
    state.flushAckPendingOutput(stream)
    await Promise.resolve()
    expect(serializeCalls).toBe(callsAfterDrop)

    altScreen = false
    state.flushAckPendingOutput(stream)
    await vi.waitFor(() => expect(stream.ackRecoveryHistoryOwed).toBe(false))
    expect(stream.ackRecoveryHistoryDeferred).toBe(false)
    expect(serializeCalls).toBe(callsAfterDrop + 1)
  })
})
