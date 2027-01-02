import {
  type TerminalStreamFrame,
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  encodeTerminalStreamJson
} from '#shared/terminal/stream/terminal-stream-protocol'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { installMultiplexCleanup } from './terminal-multiplex-cleanup'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { installMultiplexFlowControl } from './terminal-multiplex-flow-control'
import { installMultiplexFrameDelivery } from './terminal-multiplex-frame-delivery'
import { installMultiplexSlotFrames } from './terminal-multiplex-slot-frames'
import { initializeMultiplexStream } from './terminal-multiplex-stream-initialization'
import type { TerminalMultiplexStream } from './terminal-stream-types'

export const isOutput = (opcode: TerminalStreamOpcode): boolean =>
  opcode === TerminalStreamOpcode.Output || opcode === TerminalStreamOpcode.OutputSpan

export function frameText(opcode: TerminalStreamOpcode, payload: Uint8Array | undefined): string {
  const text = payload ? decodeTerminalStreamText(payload) : ''
  return opcode === TerminalStreamOpcode.OutputSpan ? JSON.parse(text).data : text
}

export function connectionWithSixBytesOfCredit() {
  const events: unknown[] = []
  const outputSeqs: number[] = []
  /** The blocks that the app's text detectors read. */
  const readText: string[] = []
  const inputAck = Promise.withResolvers<TerminalStreamFrame>()
  const runtime = new OrcaRuntimeService(partialRuntimeStore({ getSettings: () => ({}) }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installers populate the connection before any frames arrive.
  const state = {
    runtime,
    streams: new Map(),
    pendingPtyWaitControllers: new Map(),
    registerBinaryStreamHandler: () => () => {},
    ackTotalWindowBytes: 6,
    ackTotalInFlightBytes: 0,
    ackTotalHoldbackBytes: 0,
    linkEstimate: { enabled: false },
    cursor: 1,
    emit: (event: unknown) => events.push(event),
    sendBinary: (bytes: Uint8Array) => {
      const frame = decodeTerminalStreamFrame(bytes)!
      if (frame.opcode === TerminalStreamOpcode.InputAck) {
        inputAck.resolve(frame)
        return true
      }
      outputSeqs.push(frame.seq)
      const text = frameText(frame.opcode, frame.payload)
      if (text) {
        events.push([frame.streamId, text])
      }
      if (isOutput(frame.opcode)) {
        const isSpan = frame.opcode === TerminalStreamOpcode.OutputSpan
        const span = isSpan ? JSON.parse(decodeTerminalStreamText(frame.payload)) : null
        const block = (span?.coveredOutput ?? '') + (span && !frame.seq ? '' : text)
        readText.push(...(block ? [block] : []))
      }
      return true
    }
  } as unknown as TerminalMultiplexConnection
  installMultiplexFrameDelivery(state)
  installMultiplexFlowControl(state)
  installMultiplexCleanup(state)
  installMultiplexSlotFrames(state)

  async function open(streamId: number) {
    const terminal = `term-${streamId}`
    const request = {
      streamId,
      terminal,
      client: { id: 'desktop', type: 'desktop' },
      inputSessionId: 'desktop-input',
      capabilities: { ackOutput: 1, outputPause: 1, inputAck: 1, coveredOutput: 1 }
    } as const
    const stream = await initializeMultiplexStream(state, request, terminal, () => {})
    if (!stream) {
      throw new Error('stream did not attach')
    }
    stream.buffering = false
    return stream
  }

  function receive(
    stream: TerminalMultiplexStream,
    opcode: TerminalStreamOpcode,
    payload: unknown
  ) {
    state.handleSlotFrame(stream, {
      streamId: stream.streamId,
      opcode,
      seq: 0,
      payload: encodeTerminalStreamJson(payload)
    })
  }

  function exitWithTail(stream: TerminalMultiplexStream) {
    stream.outputBatcher.push('abcdef')
    stream.outputBatcher.flush()
    stream.outputBatcher.push('tail')
    state.detachStream(stream.streamId, 'exited')
  }
  return {
    state,
    events,
    outputSeqs,
    readText,
    open,
    receive,
    exitWithTail,
    runtime,
    inputAck: inputAck.promise
  }
}
