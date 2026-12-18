import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY,
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  encodeTerminalStreamFrame,
  encodeTerminalStreamText
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { TopoRuntimeService } from '../../../topo-runtime'
import { RuntimeTerminalWriter } from '../../../terminal/input/runtime-terminal-writer'
import { TerminalInputSequenceLedger } from './terminal-input-sequence-ledger'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { handleMultiplexInputFrame } from './terminal-multiplex-input-frame'
import type { TerminalMultiplexStream, TerminalViewportClient } from './terminal-stream-types'

afterEach(() => {
  vi.useRealTimers()
})

function unsequencedInputSender(
  runtime: unknown,
  terminal: string,
  client?: TerminalViewportClient,
  opts?: { supportsQueryReplyInputFlag?: boolean }
): (text: string, flags?: number) => void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unsequenced input from a desktop stream only calls `runtime` and `notifyStreamWriteUnavailable`.
  const state = {
    runtime,
    notifyStreamWriteUnavailable: vi.fn()
  } as unknown as TerminalMultiplexConnection
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unsequenced desktop stream reads only these fields.
  const stream = {
    terminal,
    ptyId: 'pty-1',
    client,
    isMobile: false,
    inputSessionId: null,
    supportsQueryReplyInputFlag: opts?.supportsQueryReplyInputFlag ?? false,
    unsequencedInputTail: Promise.resolve(),
    desktopClaimTail: Promise.resolve(true)
  } as unknown as TerminalMultiplexStream
  const ledger = new TerminalInputSequenceLedger()
  return (text, flags) =>
    handleMultiplexInputFrame(state, ledger, stream, {
      opcode: TerminalStreamOpcode.Input,
      streamId: 1,
      seq: 0,
      ...(flags ? { flags } : {}),
      payload: encodeTerminalStreamText(text)
    })
}

describe('handleMultiplexInputFrame', () => {
  it('writes unsequenced frames to the PTY in send order while a large paste is chunked', async () => {
    const written: string[] = []
    const writer = new RuntimeTerminalWriter((_ptyId, data) => {
      written.push(data)
      return true
    })
    const send = unsequencedInputSender(
      {
        sendTerminal: async (
          _handle: string,
          action: { text: string },
          options: Parameters<RuntimeTerminalWriter['writeAction']>[3]
        ) => {
          await writer.writeAction('pty-1', action, action.text, options)
          return { handle: 'terminal-1', accepted: true, bytesWritten: 0 }
        }
      },
      'terminal-1'
    )
    const paste = 'a'.repeat(50 * 1024)
    const inputs = ['\x1b[200~', paste, '\x1b[201~', 'x']
    for (const text of inputs) {
      send(text)
    }

    await vi.waitFor(() => expect(written.join('').length).toBe(inputs.join('').length))
    expect(written.map((data) => (data === paste.slice(0, data.length) ? 'paste' : data))).toEqual([
      '\x1b[200~',
      'paste',
      'paste',
      'paste',
      'paste',
      '\x1b[201~',
      'x'
    ])
  })

  it('drops a frame that arrives during a mobile lock even if the lock is released before its turn', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    let driverKind = 'idle'
    let finishFirst = (): void => {}
    const send = unsequencedInputSender(
      {
        getDriver: () => ({ kind: driverKind }),
        sendTerminal: async (_handle: string, action: { text: string }) => {
          sent.push(action.text)
          if (action.text === 'first') {
            await new Promise<void>((resolve) => (finishFirst = resolve))
          }
          return { handle: 'terminal-1', accepted: true, bytesWritten: 0 }
        }
      },
      'terminal-1',
      { id: 'desktop-1', type: 'desktop' }
    )

    send('first')
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual(['first'])
    driverKind = 'mobile'
    send('typed-during-lock')
    driverKind = 'idle'
    finishFirst()
    await vi.runAllTimersAsync()
    send('after-release')
    await vi.runAllTimersAsync()

    expect(sent).toEqual(['first', 'after-release'])
  })

  it('bounds queued frames by one endpoint re-attach wait and gives a frame queued before the loss the full wait', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    const runtime = new TopoRuntimeService()
    const writes: { data: string; reattached: boolean }[] = []
    let reattached = false
    let finishAttach = (_attached: boolean): void => {}
    runtime.setPtyController({
      write: (_ptyId: string, data: string) => {
        writes.push({ data, reattached })
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'bash',
      attach: () => new Promise<boolean>((resolve) => (finishAttach = resolve))
    })
    runtime.registerPty('pty-1', 'wt-1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both protected members are declared on TopoRuntimeService's inheritance chain.
    const internals = runtime as unknown as {
      issuePtyHandle: (pty: unknown) => string
      ptysById: Map<string, unknown>
    }
    const handle = internals.issuePtyHandle(internals.ptysById.get('pty-1'))
    const send = unsequencedInputSender(runtime, handle)
    try {
      // Stuck re-attach: frames whose turn comes once its 10 s bound has run out get no fresh wait.
      runtime.notePtyEndpointLoss('pty-1')
      for (const text of ['a', 'b', 'c']) {
        send(text)
      }
      vi.advanceTimersByTime(10_000)
      await vi.waitFor(() => expect(writes.map(({ data }) => data)).toEqual(['a', 'b', 'c']), {
        timeout: 3_000
      })

      finishAttach(true)
      await new Promise((resolve) => setImmediate(resolve))
      // A frame that arrived 15 s before a new loss still waits for that re-attach.
      send('d')
      vi.advanceTimersByTime(15_000)
      runtime.notePtyEndpointLoss('pty-1')
      await vi.advanceTimersByTimeAsync(50)
      expect(writes).toHaveLength(3)
      reattached = true
      finishAttach(true)
      await vi.waitFor(() => expect(writes[3]).toEqual({ data: 'd', reattached: true }))
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  })

  it('drops flagged synthetic replies while preserving user-typed modified F3 and legacy fallback', async () => {
    const encodedReply = encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Input,
      streamId: 1,
      seq: 7,
      flags: TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY,
      payload: encodeTerminalStreamText('\x1b[1;2R')
    })
    expect(encodedReply[3]).toBe(TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY)
    expect(decodeTerminalStreamFrame(encodedReply)).toMatchObject({
      opcode: TerminalStreamOpcode.Input,
      streamId: 1,
      seq: 7,
      flags: TERMINAL_STREAM_INPUT_FLAG_QUERY_REPLY
    })
    const encodedKey = encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Input,
      streamId: 1,
      seq: 8,
      payload: encodeTerminalStreamText('\x1b[1;2R')
    })
    expect(encodedKey[3]).toBe(0)
    expect(decodeTerminalStreamFrame(encodedKey)?.flags).toBeUndefined()

    const sent: string[] = []
    const runtime = {
      isHostPaneTerminalQueryOwner: () => true,
      sendTerminal: async (_handle: string, action: { text: string }) => {
        sent.push(action.text)
        return { handle: 'terminal-1', accepted: true, bytesWritten: action.text.length }
      }
    }
    const acks: { seq: number; kind: string }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sequenced input exercises only runtime, ack emission, and stream fields.
    const state = {
      runtime,
      notifyStreamWriteUnavailable: vi.fn(),
      sendInputAck: (_stream: unknown, seq: number, kind: string) => acks.push({ seq, kind })
    } as unknown as TerminalMultiplexConnection
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sequenced desktop stream reads only these fields.
    const flaggedStream = {
      terminal: 'terminal-1',
      ptyId: 'pty-1',
      isMobile: false,
      inputSessionId: 'sess-1',
      supportsQueryReplyInputFlag: true,
      unsequencedInputTail: Promise.resolve(),
      desktopClaimTail: Promise.resolve(true)
    } as unknown as TerminalMultiplexStream
    const ledger = new TerminalInputSequenceLedger()
    handleMultiplexInputFrame(
      state,
      ledger,
      flaggedStream,
      decodeTerminalStreamFrame(encodedReply)!
    )
    handleMultiplexInputFrame(state, ledger, flaggedStream, decodeTerminalStreamFrame(encodedKey)!)
    await vi.waitFor(() =>
      expect(acks).toEqual([
        { seq: 7, kind: 'applied' },
        { seq: 8, kind: 'applied' }
      ])
    )
    expect(sent).toEqual(['\x1b[1;2R'])

    // Older viewers without inputQueryReplyFlag still drop byte-shaped replies.
    const legacySend = unsequencedInputSender(runtime, 'terminal-1', undefined, {
      supportsQueryReplyInputFlag: false
    })
    legacySend('\x1b[?1;2c')
    legacySend('ok')
    await vi.waitFor(() => expect(sent).toEqual(['\x1b[1;2R', 'ok']))
  })
})
