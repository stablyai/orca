import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { PtyModelRestoreNeededEvent } from '#shared/terminal/replay/pty-model-restore-marker'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtyRendererDelivery } from '../../../runtime/terminal/pty/pty-host-bindings'
import { createPtyIpcSession } from '../session'
import { acceptPtyDataForRenderer } from './accept'
import { updateHiddenRendererPtyClaim } from './hidden-transition'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  clearHiddenRendererPtyDeliveryState,
  consumeHiddenRendererPtyDropMemory,
  setRendererPtyDeliveryInterest
} from '../../../pty/delivery/pty-hidden-delivery-gate'
import {
  getRetainedHiddenPtyTailChars,
  HIDDEN_TAIL_MAX_CHARS
} from '../../../pty/delivery/pty-hidden-delivery-tail'
import { ptySizes } from '../../../pty/delivery/visibility-state'
import { wirePtyIpcSession } from './wire-session'

const PTY = 'pty-hidden-tail'

function testDouble<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the fields read by the hidden delivery path under test.
  return value as T
}

function isRestoreMarker(value: unknown): value is PtyModelRestoreNeededEvent {
  return typeof value === 'object' && value !== null && 'reason' in value
}

function isDataPayload(value: unknown): value is { data: string } {
  return (
    typeof value === 'object' && value !== null && 'data' in value && typeof value.data === 'string'
  )
}

function createPane(options: { tailReplayEnabled?: boolean; retainTail?: boolean } = {}) {
  const { tailReplayEnabled = true, retainTail = true } = options
  const sent: { channel: string; payload: unknown }[] = []
  let seq = 0
  const session = createPtyIpcSession({
    mainWindow: testDouble<PtyRendererDelivery>({
      isDestroyed: () => false,
      isFocused: () => true,
      isMinimized: () => false,
      isVisible: () => true,
      webContents: {
        id: 1,
        isDestroyed: () => false,
        send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
        on: () => {},
        removeListener: () => {}
      }
    }),
    runtime: testDouble<OrcaRuntimeService>({
      parts: {
        output: {
          getPtyOutputSequence: () => seq,
          consumeLastPtyEscapeBoundary: () => undefined
        },
        views: {}
      }
    }),
    getSettings: () =>
      testDouble<GlobalSettings>({
        terminalMainSideEffectAuthority: true,
        terminalHiddenDeliveryGate: true,
        terminalHiddenOutputTailReplay: tailReplayEnabled
      })
  })
  wirePtyIpcSession(session)
  session.ptyWindowHolders.getDefaultSlot()!.dispatcherReady = true
  ptySizes.set(PTY, { cols: 80, rows: 24 })
  const print = (data: string, transformed = false): void => {
    seq += data.length
    acceptPtyDataForRenderer(
      session,
      { id: PTY, data, ...(transformed ? { transformed } : {}) },
      seq
    )
  }
  const pane = {
    session,
    print,
    setHidden: (hidden: boolean, mountedTail = retainTail) =>
      updateHiddenRendererPtyClaim(session, { id: PTY, hidden, retainTail: mountedTail }),
    markers: (): PtyModelRestoreNeededEvent[] =>
      sent
        .filter((message) => message.channel === 'pty:modelRestoreNeeded')
        .map((message) => message.payload)
        .filter(isRestoreMarker),
    deliveredData: (): string =>
      sent
        .filter((message) => message.channel === 'pty:data')
        .map((message) => message.payload)
        .filter(isDataPayload)
        .map((payload) => payload.data)
        .join('')
  }
  // The pane painted this much before it was hidden.
  print('visible\r\n')
  vi.runOnlyPendingTimers()
  pane.setHidden(true)
  return pane
}

describe('hidden delivery tail', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
    ptySizes.delete(PTY)
    _resetHiddenRendererPtyDeliveryGateForTest()
  })

  it('reveals a small hidden delta as one unhide marker carrying every dropped byte', () => {
    const pane = createPane()
    pane.print('tick 1\r\n')
    pane.print('\x1b[32mtick 2\x1b[0m\r\n')

    // No renderer wakeup while hidden, and the tail stays out of the pending queue that drives producer flow control.
    expect(pane.markers()).toEqual([])
    expect(pane.session.pendingData.size).toBe(0)

    pane.setHidden(false)
    const [unhide, ...rest] = pane.markers()
    expect(rest).toEqual([])
    expect(unhide).toEqual({
      id: PTY,
      reason: 'unhide',
      markerSeq: 34,
      hiddenDropEpisode: expect.any(Number),
      hiddenTail: {
        data: 'tick 1\r\n\x1b[32mtick 2\x1b[0m\r\n',
        startSeq: 9,
        endSeq: 34,
        cols: 80,
        rows: 24
      }
    })
    expect(pane.deliveredData()).toBe('visible\r\n')
    expect(getRetainedHiddenPtyTailChars()).toBe(0)

    // The episode is not ACKed yet: a repeated reveal repeats the marker, but the tail was handed over once.
    pane.setHidden(true)
    pane.setHidden(false)
    expect(pane.markers()[1]).toEqual({
      id: PTY,
      reason: 'unhide',
      markerSeq: 34,
      hiddenDropEpisode: unhide.hiddenDropEpisode
    })
  })

  it('sends no tail that ends inside an escape sequence, including an open Kitty graphics APC', () => {
    for (const unfinished of ['tick\x1b[3', 'img \x1b_Ga=T,f=24;AA']) {
      clearHiddenRendererPtyDeliveryState(PTY)
      const pane = createPane()
      pane.print(unfinished)
      pane.setHidden(false)
      expect(pane.markers().map(({ reason, hiddenTail }) => ({ reason, hiddenTail }))).toEqual([
        { reason: 'unhide', hiddenTail: undefined }
      ])
    }
  })

  it('reports an image too large for the tail on reveal, until its restore is painted', () => {
    const revealed = (pane: ReturnType<typeof createPane>) => {
      pane.setHidden(false)
      const { hiddenTail, droppedInlineImage } = pane.markers().at(-1)!
      return { hiddenTail, droppedInlineImage }
    }
    const pane = createPane()
    pane.print('x'.repeat(HIDDEN_TAIL_MAX_CHARS + 1))
    expect(revealed(pane)).toEqual({ hiddenTail: undefined, droppedInlineImage: undefined })

    pane.setHidden(true)
    pane.print('text \x1b')
    pane.print(`_Ga=T,f=100;${'A'.repeat(HIDDEN_TAIL_MAX_CHARS)}\x1b\\`)
    expect(revealed(pane)).toEqual({ hiddenTail: undefined, droppedInlineImage: true })

    // Hidden again before that restore painted: the next episode still owes the image.
    pane.setHidden(true)
    pane.print('more text\r\n')
    expect(revealed(pane).droppedInlineImage).toBe(true)

    const painted = pane.markers().at(-1)!.hiddenDropEpisode
    consumeHiddenRendererPtyDropMemory(PTY, painted)
    pane.setHidden(true)
    pane.print('later text\r\n')
    expect(revealed(pane).droppedInlineImage).toBeUndefined()

    // An image still queued when a raw-byte interest ends is dropped with the next chunk.
    setRendererPtyDeliveryInterest(PTY, true)
    pane.setHidden(true)
    pane.print('\x1b_Ga=T,f=100;AAAA\x1b\\')
    setRendererPtyDeliveryInterest(PTY, false)
    pane.print('text\r\n')
    expect(revealed(pane).droppedInlineImage).toBe(true)
  })
})
