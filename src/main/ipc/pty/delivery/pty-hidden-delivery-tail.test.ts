import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { PtyModelRestoreNeededEvent } from '../../../../shared/terminal/replay/pty-model-restore-marker'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { createPtyIpcSession, type PtyRendererDelivery } from '../session'
import { acceptPtyDataForRenderer } from './accept'
import { updateHiddenRendererPtyClaim } from './hidden-transition'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  clearHiddenRendererPtyDeliveryState,
  markRuntimeOwnedHiddenRendererPty,
  resetRendererScopedHiddenPtyDeliveryState
} from './pty-hidden-delivery-gate'
import { getRetainedHiddenPtyTailChars, HIDDEN_TAIL_MAX_CHARS } from './pty-hidden-delivery-tail'
import { ptySizes } from './visibility-state'
import { wirePtyIpcSession } from './wire-session'

const PTY = 'pty-hidden-tail'

function createPane() {
  const sent: { channel: string; payload: unknown }[] = []
  let seq = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delivery only sends on this window and reads the runtime's output seq.
  const session = createPtyIpcSession({
    mainWindow: {
      isDestroyed: () => false,
      webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) }
    } as unknown as PtyRendererDelivery,
    runtime: { getPtyOutputSequence: () => seq } as unknown as OrcaRuntimeService,
    getSettings: () =>
      ({
        terminalMainSideEffectAuthority: true,
        terminalHiddenDeliveryGate: true
      }) as GlobalSettings
  })
  wirePtyIpcSession(session)
  session.rendererPtyDispatcherReady = true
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
    setHidden: (hidden: boolean) => updateHiddenRendererPtyClaim(session, { id: PTY, hidden }),
    markers: () =>
      sent
        .filter((message) => message.channel === 'pty:modelRestoreNeeded')
        .map((message) => message.payload as PtyModelRestoreNeededEvent),
    deliveredData: () =>
      sent
        .filter((message) => message.channel === 'pty:data')
        .map((message) => (message.payload as { data: string }).data)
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

  it('sends no tail that would end inside an escape sequence', () => {
    const pane = createPane()
    pane.print('tick\x1b[3')
    pane.setHidden(false)

    expect(pane.markers().map(({ reason, hiddenTail }) => ({ reason, hiddenTail }))).toEqual([
      { reason: 'unhide', hiddenTail: undefined }
    ])
  })

  it('releases retained bytes on renderer reload and PTY teardown, keeping the reload episode restorable', () => {
    const pane = createPane()
    pane.print('tick 1\r\n')
    expect(getRetainedHiddenPtyTailChars()).toBe(8)

    resetRendererScopedHiddenPtyDeliveryState()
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
