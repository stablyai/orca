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

/** Publishes a phone's first screen from a real headless model that parsed `beforeCut`; returns what the phone writes, in order. */
async function publishToPhone({
  beforeCut = BEFORE_CUT,
  afterCut = AFTER_CUT,
  pendingQuery,
  pendingOutput = []
}: PhonePublication = {}): Promise<string[]> {
  const model = new HeadlessEmulator({ cols: 30, rows: 4 })
  await model.write(beforeCut)
  const snapshot = model.getSnapshot({ scrollbackRows: 0 })
  expect(snapshot.pendingEscapeTailAnsi).toBe(beforeCut.slice(beforeCut.lastIndexOf('\x1b')))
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
  await publishTerminalSubscribeBinarySnapshot(args, state, null)
  // The phone resets its xterm and writes `ESC[0m` + the snapshot, then live output.
  return [`\x1b[0m${snapshotChunks.join('')}`, ...live, afterCut]
}

async function writePhone(phoneWrites: string[]): Promise<{
  phone: ReturnType<typeof createRendererParityTerminal>
  cursorReplies: number
}> {
  const phone = createRendererParityTerminal({ cols: 30, rows: 4 })
  const replies: string[] = []
  phone.terminal.onData((data) => replies.push(data))
  for (const data of phoneWrites) {
    await writeToTerminal(phone.terminal, data)
  }
  return { phone, cursorReplies: replies.filter((data) => data.endsWith('R')).length }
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
    vi.spyOn(runtime, 'getTerminalSize').mockReturnValue({ cols: 80, rows: 24 })
    vi.spyOn(runtime, 'getMobileDisplayMode').mockReturnValue('desktop')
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
    vi.spyOn(runtime, 'getMobileDisplayMode').mockReturnValue('desktop')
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
