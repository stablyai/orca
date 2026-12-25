import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { PtyModelRestoreNeededEvent } from '../../../../shared/terminal/replay/pty-model-restore-marker'
import {
  advancePartialEscapeTailWithState,
  GROUND_PARTIAL_ESCAPE_TAIL_STATE
} from '../../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { createPtyIpcSession, type PtyRendererDelivery } from '../session'
import { acceptPtyDataForRenderer } from './accept'
import { invalidateHiddenRendererPtyTail, updateHiddenRendererPtyClaim } from './hidden-transition'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  clearHiddenRendererPtyDeliveryState,
  markRuntimeOwnedHiddenRendererPty,
  resetRendererScopedHiddenPtyDeliveryStateForPredicate
} from './pty-hidden-delivery-gate'
import { getRetainedHiddenPtyTailChars, HIDDEN_TAIL_MAX_CHARS } from './pty-hidden-delivery-tail'
import { _resetPtyEscapeBoundaryForTest } from './pty-escape-boundary'
import { ptySizes } from './visibility-state'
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

function createPane(
  options: { tailReplayEnabled?: boolean; retainTail?: boolean; inlineImagesEnabled?: boolean } = {}
) {
  const { tailReplayEnabled = true, retainTail = true, inlineImagesEnabled = true } = options
  const sent: { channel: string; payload: unknown }[] = []
  let seq = 0
  let escapeTail = GROUND_PARTIAL_ESCAPE_TAIL_STATE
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
      getPtyOutputSequence: () => seq,
      consumeLastPtyEscapeBoundary: (_id: string, data: string) => {
        const previous = escapeTail
        escapeTail = advancePartialEscapeTailWithState(previous.tail, data)
        return {
          beforeTail: previous.tail,
          beforeStatePrefix: previous.statePrefix,
          afterStatePrefix: escapeTail.statePrefix
        }
      }
    }),
    getSettings: () =>
      testDouble<GlobalSettings>({
        terminalMainSideEffectAuthority: true,
        terminalHiddenDeliveryGate: true,
        terminalHiddenOutputTailReplay: tailReplayEnabled,
        terminalInlineImages: inlineImagesEnabled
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
    _resetPtyEscapeBoundaryForTest()
  })

  it('answers a split SIXEL read without losing hidden history or the first visible bytes', () => {
    const pane = createPane()
    pane.print('hidden\x1b[?2;1;')
    pane.print('0S\x1b[?1;3;16S')
    pane.print('tail')
    pane.setHidden(false)
    pane.print('visible again')
    vi.runOnlyPendingTimers()

    expect(pane.markers().map((marker) => marker.hiddenTail?.data)).toEqual([
      'hidden\x1b[?2;1;0S\x1b[?1;3;16Stail'
    ])
    expect(pane.deliveredData()).toBe('visible\r\n\x1b[?2;1;0Svisible again')
  })

  it('does not forward SIXEL reads when inline images are disabled', () => {
    const pane = createPane({ inlineImagesEnabled: false })
    pane.print('\x1b[?2;1;0S\x1b[?1;1;0;0S')
    vi.runOnlyPendingTimers()
    expect(pane.deliveredData()).toBe('visible\r\n')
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

  it.each([
    ['exceeds the per-PTY budget', (pane) => pane.print('x'.repeat(HIDDEN_TAIL_MAX_CHARS))],
    ['is a transformed chunk with no 1:1 seq mapping', (pane) => pane.print('cleaned', true)],
    [
      'follows a PTY resize',
      (pane) => {
        ptySizes.set(PTY, { cols: 100, rows: 30 })
        pane.print('redraw\r\n')
      }
    ],
    [
      'lands after a runtime-owned hide took over',
      (pane) => {
        markRuntimeOwnedHiddenRendererPty(PTY)
        pane.print('more\r\n')
      }
    ],
    [
      'transitions from mounted hidden pane to parked watcher',
      (pane) => {
        pane.setHidden(true, false)
      }
    ],
    [
      'is invalidated by resize A->B->A or exit before teardown',
      (pane) => {
        invalidateHiddenRendererPtyTail(pane.session, PTY)
      }
    ]
  ] satisfies [string, (pane: ReturnType<typeof createPane>) => void][])(
    'falls back to the drop marker and a plain unhide when hidden output %s',
    (_name, breakTail) => {
      const pane = createPane()
      pane.print('tick 1\r\n')
      expect(pane.markers()).toEqual([])

      breakTail(pane)
      expect(pane.markers().map((marker) => marker.reason)).toEqual(['hidden-drop'])
      expect(getRetainedHiddenPtyTailChars()).toBe(0)

      pane.setHidden(false)
      const [drop, unhide] = pane.markers()
      expect(unhide.reason).toBe('unhide')
      expect(unhide.hiddenDropEpisode).toBe(drop.hiddenDropEpisode)
      expect(unhide.hiddenTail).toBeUndefined()
    }
  )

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

  it('sends a tail holding a complete Kitty graphics APC so reveal can draw its image', () => {
    const pane = createPane()
    const data = 'img \x1b_Ga=T,f=24;AAAA\x1b\\ done\r\n'
    const startSeq = 'visible\r\n'.length
    pane.print(data)
    pane.setHidden(false)
    expect(pane.markers().map(({ reason, hiddenTail }) => ({ reason, hiddenTail }))).toEqual([
      {
        reason: 'unhide',
        hiddenTail: { data, startSeq, endSeq: startSeq + data.length, cols: 80, rows: 24 }
      }
    ])
  })

  it('retains no tail for parked watchers or when the kill switch is off', () => {
    const parked = createPane({ retainTail: false })
    parked.print('parked output\r\n')
    expect(getRetainedHiddenPtyTailChars()).toBe(0)
    expect(parked.markers().map((marker) => marker.reason)).toEqual(['hidden-drop'])

    clearHiddenRendererPtyDeliveryState(PTY)
    const disabled = createPane({ tailReplayEnabled: false })
    disabled.print('disabled output\r\n')
    expect(getRetainedHiddenPtyTailChars()).toBe(0)
    expect(disabled.markers().map((marker) => marker.reason)).toEqual(['hidden-drop'])
  })

  it('releases retained bytes on renderer reload and PTY teardown, keeping the reload episode restorable', () => {
    const pane = createPane()
    pane.print('tick 1\r\n')
    expect(getRetainedHiddenPtyTailChars()).toBe(8)

    resetRendererScopedHiddenPtyDeliveryStateForPredicate(() => true)
    expect(getRetainedHiddenPtyTailChars()).toBe(0)
    pane.setHidden(false)
    expect(pane.markers().map(({ reason, hiddenTail }) => ({ reason, hiddenTail }))).toEqual([
      { reason: 'unhide', hiddenTail: undefined }
    ])

    pane.setHidden(true)
    pane.print('tick 2\r\n')
    expect(getRetainedHiddenPtyTailChars()).toBe(8)
    clearHiddenRendererPtyDeliveryState(PTY)
    expect(getRetainedHiddenPtyTailChars()).toBe(0)
  })
})
