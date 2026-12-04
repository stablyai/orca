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
  clearTerminalResizeRoundTripWindowForTransports,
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

  it('fires ordered markers on hidden-to-visible without coalescing async traces', () => {
    const ackState: { listener: ((payload: PtyResizeAckPayload) => void) | null } = {
      listener: null
    }
    const sentPayloads: { id: string; cols: number; rows: number; traceId?: number }[] = []
    vi.stubGlobal('window', {
      api: {
        pty: {
          resize: (id: string, cols: number, rows: number, traceId?: number) => {
            sentPayloads.push({ id, cols, rows, traceId })
          },
          onResizeAck: (cb: (payload: PtyResizeAckPayload) => void) => {
            ackState.listener = cb
            return () => {
              ackState.listener = null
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
    // Overlapping wake signal must not refill remaining traces back to 2.
    armTerminalResizeRoundTripForTransports(transports, 'system-resumed')
    expect(transport.resize(100, 31)).toBe(true)
    // Overlapping wake signal after budget exhaustion must not refill traces within the same window.
    armTerminalResizeRoundTripForTransports(transports, 'system-resumed')
    expect(transport.resize(100, 32)).toBe(true)

    expect(sentPayloads).toEqual([
      { id: '/Users/dev/worktree@@pty-wake', cols: 100, rows: 30, traceId: 1 },
      { id: '/Users/dev/worktree@@pty-wake', cols: 100, rows: 31, traceId: 2 },
      { id: '/Users/dev/worktree@@pty-wake', cols: 100, rows: 32, traceId: undefined }
    ])

    // Deliver both acks asynchronously after both sends so consecutive same-kind markers occur.
    ackState.listener?.({
      id: '/Users/dev/worktree@@pty-wake',
      traceId: 1,
      applied: true,
      via: 'daemon',
      applyMs: 4.2,
      daemonApplyMs: 1.5,
      mainDurationMs: 4.6
    })
    ackState.listener?.({
      id: '/Users/dev/worktree@@pty-wake',
      traceId: 2,
      applied: true,
      via: 'daemon',
      applyMs: 2.1,
      daemonApplyMs: 0.7,
      mainDurationMs: 2.3
    })

    const crumbs = getTerminalFreezeBreadcrumbs()
    expect(crumbs.map((entry) => [entry.kind, entry.detail?.traceId])).toEqual([
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.sent, 1],
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.sent, 2],
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.ackReceived, 1],
      [TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.ackReceived, 2]
    ])
    expect(crumbs[0].detail).toEqual({
      id: '…@@pty-wake',
      traceId: 1,
      cols: 100,
      rows: 30,
      trigger: 'visibilitychange'
    })
    expect(crumbs[2].detail).toMatchObject({
      id: '…@@pty-wake',
      traceId: 1,
      applied: true,
      via: 'daemon',
      applyMs: 4.2,
      daemonApplyMs: 1.5,
      mainDurationMs: 4.6
    })
    expect(typeof crumbs[2].detail?.roundTripMs).toBe('number')
    expect(getTerminalResizeRoundTripStateCountsForTests()).toEqual({
      armedCount: 1,
      pendingAckCount: 0
    })

    // A genuine hide clears the exhausted window so the next reveal receives a fresh budget.
    clearTerminalResizeRoundTripWindowForTransports(transports)
    expect(getTerminalResizeRoundTripStateCountsForTests().armedCount).toBe(0)
    armTerminalResizeRoundTripForTransports(transports, 'pane-visible')
    expect(transport.resize(100, 33)).toBe(true)
    expect(sentPayloads.at(-1)?.traceId).toBe(3)
  })

  it('skips remote PTYs, ignores mismatched acks, and bounds/sweeps lost acks', () => {
    armTerminalResizeRoundTripForPty('remote:env-1@@pty-remote', 'visibilitychange', 1_000)
    expect(getTerminalResizeRoundTripStateCountsForTests().armedCount).toBe(0)

    armTerminalResizeRoundTripForPty('/repo@@pty-live', 'visibilitychange', 1_000)
    const liveTraceId = beginTerminalResizeRoundTrip('/repo@@pty-live', 80, 24, 1_000)
    expect(liveTraceId).toBeDefined()
    // Delayed ack for another PTY reusing the same numeric traceId must not consume the live trace.
    recordTerminalResizeRoundTripAckReceived(
      { id: '/repo@@pty-old-renderer', traceId: liveTraceId ?? -1, applied: true },
      1_100
    )
    expect(getTerminalResizeRoundTripStateCountsForTests().pendingAckCount).toBe(1)
    expect(getTerminalFreezeBreadcrumbs().map((e) => e.kind)).toEqual([
      TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS.sent
    ])

    resetTerminalResizeRoundTripTimingForTests()
    resetTerminalFreezeBreadcrumbsForTests()

    for (let i = 0; i < 40; i += 1) {
      armTerminalResizeRoundTripForPty(`pty-${i}`, 'pane-visible', 1_000)
    }
    expect(getTerminalResizeRoundTripStateCountsForTests().armedCount).toBe(32)
    expect(beginTerminalResizeRoundTrip('pty-0', 80, 24, 1_000)).toBeUndefined()
    expect(beginTerminalResizeRoundTrip('pty-39', 80, 24, 7_000)).toBeUndefined()

    resetTerminalResizeRoundTripTimingForTests()
    resetTerminalFreezeBreadcrumbsForTests()

    let survivingTraceId = 0
    for (let i = 0; i < 40; i += 1) {
      armTerminalResizeRoundTripForPty(`pty-lost-${i}`, 'visibilitychange', 10_000)
      const traceId = beginTerminalResizeRoundTrip(`pty-lost-${i}`, 80, 24, 10_000)
      expect(traceId).toBeDefined()
      if (i === 38 && traceId !== undefined) {
        survivingTraceId = traceId
      }
    }
    expect(getTerminalResizeRoundTripStateCountsForTests().pendingAckCount).toBe(32)

    clearTerminalResizeRoundTripForPty('pty-lost-39')
    expect(getTerminalResizeRoundTripStateCountsForTests().pendingAckCount).toBe(31)

    recordTerminalResizeRoundTripAckReceived(
      { id: 'pty-lost-38', traceId: survivingTraceId, applied: true },
      25_000
    )
    expect(getTerminalResizeRoundTripStateCountsForTests().pendingAckCount).toBe(0)
  })
})
