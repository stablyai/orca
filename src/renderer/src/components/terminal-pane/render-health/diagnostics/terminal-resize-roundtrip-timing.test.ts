import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS,
  type PtyResizeAckPayload
} from '../../../../../../shared/terminal/pty/diagnostics/pty-resize-roundtrip-diagnostics'
import {
  getTerminalFreezeBreadcrumbs,
  resetTerminalFreezeBreadcrumbsForTests
} from './terminal-freeze-breadcrumbs'
import {
  armTerminalResizeRoundTripForPty,
  armTerminalResizeRoundTripForTransports,
  beginTerminalResizeRoundTrip,
  clearTerminalResizeRoundTripForPty,
  getTerminalResizeRoundTripStateCountsForTests,
  recordTerminalResizeRoundTripAckReceived,
  resetTerminalResizeRoundTripTimingForTests
} from './terminal-resize-roundtrip-timing'
import { createIpcPtyTransport } from '../../pty-transport/ipc/pty-transport'
import { reattachPtyDispatcherPushListeners } from '../../pty-transport/delivery/pty-dispatcher'

describe('terminal resize round-trip timing (renderer)', () => {
  beforeEach(() => {
    resetTerminalResizeRoundTripTimingForTests()
    resetTerminalFreezeBreadcrumbsForTests()
  })

  afterEach(() => {
    resetTerminalResizeRoundTripTimingForTests()
    resetTerminalFreezeBreadcrumbsForTests()
    vi.unstubAllGlobals()
  })

  it('records nothing in steady state and omits traceId on transport.resize', () => {
    const resize = vi.fn()
    const onResizeAck = vi.fn(() => () => {})
    vi.stubGlobal('window', {
      api: {
        pty: {
          resize,
          onResizeAck,
          claimViewport: vi.fn(),
          onData: vi.fn(() => () => {}),
          onReplay: vi.fn(() => () => {}),
          onExit: vi.fn(() => () => {}),
          kill: vi.fn()
        }
      }
    })

    const transport = createIpcPtyTransport()
    transport.attach({ existingPtyId: '/repo@@pty-steady', callbacks: {} })
    expect(transport.resize(120, 40)).toBe(true)

    expect(resize).toHaveBeenCalledTimes(1)
    expect(resize).toHaveBeenCalledWith('/repo@@pty-steady', 120, 40)
    expect(getTerminalFreezeBreadcrumbs()).toEqual([])
    expect(getTerminalResizeRoundTripStateCountsForTests()).toEqual({
      armedCount: 0,
      pendingAckCount: 0
    })
  })

  it('fires sent and ack-received in order on hidden-to-visible and caps traces per transition', () => {
    let ackListener: ((payload: PtyResizeAckPayload) => void) | null = null
    const sentPayloads: { id: string; cols: number; rows: number; traceId?: number }[] = []
    vi.stubGlobal('window', {
      api: {
        pty: {
          resize: (id: string, cols: number, rows: number, traceId?: number) => {
            sentPayloads.push({ id, cols, rows, traceId })
            if (traceId !== undefined) {
              ackListener?.({
                id,
                traceId,
                applied: true,
                via: 'daemon',
                applyMs: 4.2,
                daemonApplyMs: 1.5,
                mainDurationMs: 4.6
              })
            }
          },
          onResizeAck: (cb: (payload: PtyResizeAckPayload) => void) => {
            ackListener = cb
            return () => {
              ackListener = null
            }
          },
          claimViewport: vi.fn(),
          onData: vi.fn(() => () => {}),
          onReplay: vi.fn(() => () => {}),
          onExit: vi.fn(() => () => {}),
          kill: vi.fn()
        }
      }
    })

    const transport = createIpcPtyTransport()
    transport.attach({ existingPtyId: '/Users/dev/worktree@@pty-wake', callbacks: {} })
    reattachPtyDispatcherPushListeners()
    resetTerminalFreezeBreadcrumbsForTests()
    const transports = new Map([[1, transport]])

    armTerminalResizeRoundTripForTransports(transports, 'visibilitychange')
    expect(transport.resize(100, 30)).toBe(true)
    expect(transport.resize(100, 31)).toBe(true)
    // Third resize in the same transition exceeds the per-terminal cap and drops back to steady state.
    expect(transport.resize(100, 32)).toBe(true)

    expect(sentPayloads).toEqual([
      { id: '/Users/dev/worktree@@pty-wake', cols: 100, rows: 30, traceId: 1 },
      { id: '/Users/dev/worktree@@pty-wake', cols: 100, rows: 31, traceId: 2 },
      { id: '/Users/dev/worktree@@pty-wake', cols: 100, rows: 32, traceId: undefined }
    ])

    const crumbs = getTerminalFreezeBreadcrumbs()
    expect(crumbs.map((entry) => entry.kind)).toEqual([
      TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.sent,
      TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.ackReceived,
      TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.sent,
      TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.ackReceived
    ])
    expect(crumbs[0].detail).toEqual({
      id: '…@@pty-wake',
      traceId: 1,
      cols: 100,
      rows: 30,
      trigger: 'visibilitychange'
    })
    expect(crumbs[1].detail).toMatchObject({
      id: '…@@pty-wake',
      traceId: 1,
      applied: true,
      via: 'daemon',
      applyMs: 4.2,
      daemonApplyMs: 1.5,
      mainDurationMs: 4.6
    })
    expect(typeof crumbs[1].detail?.roundTripMs).toBe('number')
    expect(getTerminalResizeRoundTripStateCountsForTests()).toEqual({
      armedCount: 0,
      pendingAckCount: 0
    })
  })

  it('bounds armed terminals, expires windows, and sweeps lost acks on TTL or PTY disconnect', () => {
    for (let i = 0; i < 40; i += 1) {
      armTerminalResizeRoundTripForPty(`pty-${i}`, 'pane-visible', 1_000)
    }
    expect(getTerminalResizeRoundTripStateCountsForTests().armedCount).toBe(32)
    expect(beginTerminalResizeRoundTrip('pty-0', 80, 24, 1_000)).toBeUndefined()
    expect(beginTerminalResizeRoundTrip('pty-39', 80, 24, 7_000)).toBeUndefined()

    resetTerminalResizeRoundTripTimingForTests()
    resetTerminalFreezeBreadcrumbsForTests()

    for (let i = 0; i < 40; i += 1) {
      armTerminalResizeRoundTripForPty(`pty-lost-${i}`, 'visibilitychange', 10_000)
      expect(beginTerminalResizeRoundTrip(`pty-lost-${i}`, 80, 24, 10_000)).toBeDefined()
    }
    expect(getTerminalResizeRoundTripStateCountsForTests().pendingAckCount).toBe(32)

    clearTerminalResizeRoundTripForPty('pty-lost-39')
    expect(getTerminalResizeRoundTripStateCountsForTests().pendingAckCount).toBe(31)

    recordTerminalResizeRoundTripAckReceived(
      { id: 'pty-lost-38', traceId: 39, applied: true },
      25_000
    )
    expect(getTerminalResizeRoundTripStateCountsForTests().pendingAckCount).toBe(0)
  })
})
