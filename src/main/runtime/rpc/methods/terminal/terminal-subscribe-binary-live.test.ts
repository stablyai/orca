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

/** Rotates the phone while `duringSerialize` arrives, then sends `after`; returns the phone's rows.
 *  `afterCapture` arrives once the screen is taken but before its answer gets back, so the screen is behind. */
async function rotateWhileOutputArrives(
  duringSerialize: string,
  after = '',
  snapshotByteBudget?: number,
  afterCapture = ''
): Promise<string[]> {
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
      const seq = outputSeq
      if (afterCapture) {
        await ptyOutput(afterCapture)
      }
      return {
        data: snapshot.rehydrateSequences + snapshot.snapshotAnsi,
        scrollbackAnsi: snapshot.scrollbackAnsi,
        pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi,
        cols: snapshot.cols,
        rows: snapshot.rows,
        seq,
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
  // The phone rotates; its new width starts a restream.
  model.resize(24, 6)
  onResize!({ cols: 24, rows: 6, displayMode: 'auto', reason: 'apply-layout' })
  await ptyOutput(duringSerialize)
  finishSerializing()
  // Past the output batcher's flush interval.
  await new Promise((resolve) => setTimeout(resolve, 30))
  if (after) {
    await ptyOutput(after)
    state.outputBatcher.flush()
  }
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
  return visibleRows(phone.terminal).slice(0, 3)
}

describe('phone resize restream', () => {
  it('does not repeat output that arrived while the new-width screen was serialized', async () => {
    expect(await rotateWhileOutputArrives('two\r\n')).toEqual(['one', 'two', ''])
  })

  it('lets the next chunk finish an escape cut where the new-width screen was taken', async () => {
    expect(await rotateWhileOutputArrives('two\r\n\x1b[38;2;200;', '30;30mred')).toEqual([
      'one',
      'two',
      'red'
    ])
  })

  // The batch kept after a screen that is behind already holds the cut escape; the restored tail plus the
  // batch's own copy would read `\x1b[2` + `J…` as erase-display.
  it('keeps the screen when output arrives after it was taken, mid-escape', async () => {
    expect(await rotateWhileOutputArrives('Jupiter\r\n\x1b[2', '', undefined, 'mred')).toEqual([
      'one',
      'Jupiter',
      'Jupiter'
    ])
  })

  it('sends output that arrived while serializing after a screen the byte budget emptied', async () => {
    expect(await rotateWhileOutputArrives('two\r\n', '', 1)).toEqual(['two', '', ''])
  })

  it('keeps an escape cut out of a screen the byte budget emptied', async () => {
    expect(await rotateWhileOutputArrives('two\r\n\x1b]0;title', '\x07red', 1)).toEqual([
      'two',
      'red',
      ''
    ])
  })
})
