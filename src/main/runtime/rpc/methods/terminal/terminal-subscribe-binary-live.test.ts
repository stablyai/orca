import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamText
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import {
  createRendererParityTerminal,
  visibleRows,
  writeToTerminal
} from '../../../../../shared/terminal/replay/testing/terminal-restore-parity-fixture'
import { activateTerminalSubscribeBinaryLive } from './terminal-subscribe-binary-live'
import { createTerminalOutputBatcher } from './terminal-output-batcher'
import type {
  TerminalSubscribeBinaryState,
  TerminalSubscriptionArgs
} from './terminal-subscribe-types'

type PhoneEvent = { kind: 'output' | 'snapshot'; data: string }

describe('phone resize restream', () => {
  it('does not repeat output that arrived while the new-width screen was serialized', async () => {
    const model = new HeadlessEmulator({ cols: 30, rows: 6 })
    const events: PhoneEvent[] = []
    let snapshotText = ''
    let outputSeq = 0
    let onResize: ((event: Record<string, unknown>) => void) | null = null
    let finishSerializing!: () => void
    const serializing = new Promise<void>((resolve) => {
      finishSerializing = resolve
    })
    const runtime = {
      subscribeToTerminalResize: (_ptyId: string, listener: typeof onResize) => {
        onResize = listener
        return () => {}
      },
      isTerminalAlternateScreen: () => false,
      getPtyOutputSequence: () => outputSeq,
      // A provider or renderer capture answers after an IPC round trip.
      serializeTerminalBuffer: async () => {
        await serializing
        const snapshot = model.getSnapshot({ scrollbackRows: 1000 })
        return {
          data: snapshot.rehydrateSequences + snapshot.snapshotAnsi,
          scrollbackAnsi: snapshot.scrollbackAnsi,
          cols: snapshot.cols,
          rows: snapshot.rows,
          seq: outputSeq,
          source: 'headless'
        }
      }
    }
    const state = {
      streamId: 1,
      closed: false,
      resizeGeneration: 0,
      lastResizeCols: 30,
      displayMode: 'auto',
      lateRendererReadyPromise: null,
      outputBatcher: createTerminalOutputBatcher((data) => events.push({ kind: 'output', data })),
      sendFrame: (opcode: TerminalStreamOpcode, payload?: Uint8Array) => {
        if (opcode === TerminalStreamOpcode.SnapshotStart) {
          snapshotText = ''
        } else if (opcode === TerminalStreamOpcode.SnapshotChunk && payload) {
          snapshotText += decodeTerminalStreamText(payload)
        } else if (opcode === TerminalStreamOpcode.SnapshotEnd) {
          events.push({ kind: 'snapshot', data: snapshotText })
        }
        return true
      }
    } as unknown as TerminalSubscribeBinaryState
    const args = {
      params: {},
      runtime,
      emit: () => {},
      ptyId: 'pty-1',
      clientId: undefined,
      isMobile: true,
      supportsDesktopViewportClaims: false
    } as unknown as TerminalSubscriptionArgs
    activateTerminalSubscribeBinaryLive(args, state, null)
    const ptyOutput = async (data: string): Promise<void> => {
      outputSeq += data.length
      await model.write(data)
      state.outputBatcher.push(data, { seq: outputSeq, rawLength: data.length })
    }

    await ptyOutput('one\r\n')
    state.outputBatcher.flush()
    // The phone rotates; its new width starts a restream.
    model.resize(24, 6)
    onResize!({ cols: 24, rows: 6, displayMode: 'auto', reason: 'apply-layout' })
    await ptyOutput('two\r\n')
    finishSerializing()
    // Past the output batcher's flush interval.
    await new Promise((resolve) => setTimeout(resolve, 30))
    model.dispose()

    // The phone writes output as it comes and replaces its screen with each snapshot.
    const phone = createRendererParityTerminal({ cols: 24, rows: 6 })
    for (const event of events) {
      if (event.kind === 'snapshot') {
        phone.terminal.reset()
      }
      await writeToTerminal(
        phone.terminal,
        event.kind === 'snapshot' ? `\x1b[0m${event.data}` : event.data
      )
    }
    expect(visibleRows(phone.terminal).slice(0, 3)).toEqual(['one', 'two', ''])
  })
})
