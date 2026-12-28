import { describe, expect, it, vi } from 'vitest'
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

/** Rotates the phone while `during` arrives, then sends `after`; returns the phone's rows. */
async function phoneRowsAfterRotate(
  during: string,
  after: string,
  snapshotByteBudget?: number
): Promise<string[]> {
  const model = new HeadlessEmulator({ cols: 30, rows: 6 })
  const events: { snapshot: boolean; data: string }[] = []
  let snapshotText = ''
  let outputSeq = 0
  let onResize: ((event: Record<string, unknown>) => void) | null = null
  let finishSerializing!: () => void
  const serializing = new Promise<void>((resolve) => (finishSerializing = resolve))
  const runtime = {
    parts: {
      views: {
        subscribeToTerminalResize: (_ptyId: string, listener: typeof onResize) => {
          onResize = listener
          return () => {}
        }
      },
      output: { getPtyOutputSequence: () => outputSeq },
      screens: {
        isTerminalAlternateScreen: () => false,
        // A provider or renderer capture answers after an IPC round trip.
        serializeTerminalBuffer: async () => {
          await serializing
          const snapshot = model.getSnapshot({ scrollbackRows: 1000 })
          return {
            data: snapshot.rehydrateSequences + snapshot.snapshotAnsi,
            scrollbackAnsi: snapshot.scrollbackAnsi,
            pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi,
            cols: snapshot.cols,
            rows: snapshot.rows,
            seq: outputSeq,
            source: 'headless'
          }
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resize path reads only these fields.
  const state = {
    streamId: 1,
    closed: false,
    resizeGeneration: 0,
    lastResizeCols: 30,
    displayMode: 'auto',
    lateRendererReadyPromise: null,
    outputBatcher: createTerminalOutputBatcher((data) => events.push({ snapshot: false, data })),
    sendFrame: (opcode: TerminalStreamOpcode, payload?: Uint8Array) => {
      if (opcode === TerminalStreamOpcode.SnapshotStart) {
        snapshotText = ''
      } else if (opcode === TerminalStreamOpcode.SnapshotChunk && payload) {
        snapshotText += decodeTerminalStreamText(payload)
      } else if (opcode === TerminalStreamOpcode.SnapshotEnd) {
        events.push({ snapshot: true, data: snapshotText })
      }
      return true
    }
  } as unknown as TerminalSubscribeBinaryState
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resize path reads only these fields.
  const args = {
    params: { snapshotByteBudget },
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
  model.resize(24, 6)
  onResize!({ cols: 24, rows: 6, displayMode: 'auto', reason: 'apply-layout' })
  await ptyOutput(during)
  finishSerializing()
  await vi.waitFor(() => expect(events.some((event) => event.snapshot)).toBe(true))
  await ptyOutput(after)
  state.outputBatcher.flush()
  model.dispose()

  // The phone writes output as it comes and replaces its screen with each snapshot.
  const phone = createRendererParityTerminal({ cols: 24, rows: 6 })
  for (const event of events) {
    if (event.snapshot) {
      phone.terminal.reset()
    }
    await writeToTerminal(phone.terminal, event.snapshot ? `\x1b[0m${event.data}` : event.data)
  }
  return visibleRows(phone.terminal).slice(0, 3)
}

describe('phone resize restream', () => {
  it('never repeats output that arrived while the new-width screen was serialized', async () => {
    // Plain output, an escape cut where the screen was taken, and a screen the byte budget emptied.
    expect(await phoneRowsAfterRotate('two\r\n', '')).toEqual(['one', 'two', ''])
    expect(await phoneRowsAfterRotate('two\r\n\x1b[38;2;200;', '30;30mred')).toEqual([
      'one',
      'two',
      'red'
    ])
    expect(await phoneRowsAfterRotate('two\r\n\x1b]0;title', '\x07red', 1)).toEqual([
      'two',
      'red',
      ''
    ])
  })
})
