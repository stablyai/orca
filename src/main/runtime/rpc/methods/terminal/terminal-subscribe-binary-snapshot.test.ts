import { describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import { OrcaRuntimeService } from '../../../orca-runtime'
import {
  TerminalStreamOpcode,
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
import { sendTerminalCreditRecoverySnapshot } from './terminal-subscribe-recovery-snapshot'
import { publishTerminalSubscribeBinarySnapshot } from './terminal-subscribe-binary-snapshot'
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
  /** Bytes the model parsed before the snapshot; its seq is their length. */
  beforeCut?: string
  /** Live bytes the phone receives once the stream is live. */
  afterCut?: string
  creditRecovery?: boolean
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
  creditRecovery,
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
  vi.spyOn(runtime, 'serializeTerminalBuffer').mockResolvedValue({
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
    const delivered = Promise.withResolvers<void>()
    const credit = createTerminalOutputCredit({
      send: (data, meta) => {
        live.push(data)
        if (meta) {
          delivered.resolve()
        }
      },
      sendRecoverySnapshot: () => sendTerminalCreditRecoverySnapshot(args, state)
    })
    const fullWindow = ' '.repeat(512 * 1024)
    credit.deliver(fullWindow)
    live.length = 0
    const held = beforeCut + afterCut
    credit.deliver(held, { seq: held.length, rawLength: held.length })
    credit.recoverHeldOutput()
    credit.acknowledge(fullWindow.length)
    await delivered.promise
    credit.dispose()
    return [snapshotChunks.join(''), ...live]
  }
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

  it('keeps the escape whole around a replayed query', async () => {
    const beforeCut = `$ \x1b[6n${BEFORE_CUT.slice(2)}`
    const { phone, cursorReplies } = await writePhone(
      await publishToPhone({ beforeCut, pendingQuery: queryAt('\x1b[6n', 2) })
    )
    expect(cursorReplies).toBe(1)
    expect(visibleRows(phone.terminal)[1]).toBe('Error')
    await expectPhoneMatchesDesktop(phone, beforeCut + AFTER_CUT)
  })

  it('recovers held output with one query reply and the exact parser state at the cut', async () => {
    const beforeCut = 'abc\x1b[6n\x1b['
    const afterCut = '31mRED'
    const { phone, cursorReplies } = await writePhone(
      await publishToPhone({ beforeCut, afterCut, creditRecovery: true })
    )
    expect(cursorReplies).toBe(1)
    expect(visibleRows(phone.terminal)[0]).toBe('abcRED')
    await expectPhoneMatchesDesktop(phone, beforeCut + afterCut)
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

it('replays only the query completed after credit ran out across a recovery reset', async () => {
  const sent: string[] = []
  const resumed = Promise.withResolvers<void>()
  const window = `\x1b[5n${' '.repeat(512 * 1024 - 7)}\x1b[6`
  const held = `n${' '.repeat(2 * 1024 * 1024)}`
  const seq = window.length + held.length
  const credit = createTerminalOutputCredit({
    send: (data) => {
      sent.push(data)
      if (data === 'live') {
        resumed.resolve()
      }
    },
    sendRecoverySnapshot: async () => ({ seq, escapeTail: '' })
  })
  credit.deliver(window, { seq: window.length, rawLength: window.length })
  credit.deliver(held, { seq, rawLength: held.length })
  credit.deliver('live', { seq: seq + 4, rawLength: 4 })
  credit.acknowledge(window.length)
  await resumed.promise
  expect(sent.slice(1)).toEqual(['\x1b[6n', 'live'])
  credit.dispose()
})
