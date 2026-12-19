import { describe, expect, it, vi } from 'vitest'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpChildSessionObserver } from '../launch/acp-launch-contract'
import { AcpSessionLaneSlot } from './acp-session-lane-slot'

function makeLane(providerSessionId = 'provider-session-1'): AcpStructuredLane {
  return new AcpStructuredLane({
    sink: {
      tryAppendTransition: (transition) => {
        transition.onPublished?.()
        return { accepted: true }
      }
    },
    sessionId: 'orca-session-1',
    agent: 'test-agent',
    agentName: 'Test Agent',
    generation: 'gen-1',
    providerSessionId,
    dialect: GENERIC_ACP_DIALECT,
    logger: { warn: () => {}, error: () => {} },
    onInputAccepted: () => {},
    onFailed: () => {}
  })
}

function makeObserver(): AcpChildSessionObserver & {
  observeUpdate: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
} {
  return {
    observeUpdate: vi.fn(),
    start: vi.fn(),
    dispose: vi.fn()
  }
}

describe('AcpSessionLaneSlot', () => {
  it('resets reattaching, lane, history, and child updates on clear()', () => {
    const slot = new AcpSessionLaneSlot()
    const firstLane = makeLane('provider-1')
    const firstObserver = makeObserver()
    const secondLane = makeLane('provider-2')
    const secondObserver = makeObserver()

    try {
      slot.open({
        launch: {
          args: [],
          env: {},
          spec: {
            historyCatchUp: 'prompt-id',
            observeChildSessions: () => firstObserver
          }
        },
        lane: firstLane,
        providerSessionId: 'provider-1',
        attaching: true,
        onReplayOverflow: () => {},
        now: () => 1_000
      })

      expect(slot.reattaching).toBe(true)
      expect(slot.history).not.toBeNull()

      slot.observeChildUpdate({ sessionUpdate: 'tool_call', step: 1 })
      slot.clear()

      expect(slot.lane).toBeNull()
      expect(slot.reattaching).toBe(false)
      expect(slot.history).toBeNull()
      expect(firstObserver.dispose).toHaveBeenCalledTimes(1)

      // Updates arriving while cleared must not be buffered as deferred reattach updates.
      slot.observeChildUpdate({ sessionUpdate: 'tool_call', step: 2 })

      slot.open({
        launch: {
          args: [],
          env: {},
          spec: {
            observeChildSessions: () => secondObserver
          }
        },
        lane: secondLane,
        providerSessionId: 'provider-2',
        attaching: false,
        onReplayOverflow: () => {},
        now: () => 2_000
      })

      slot.finishLoad()
      expect(secondObserver.observeUpdate).not.toHaveBeenCalled()
    } finally {
      firstLane.dispose()
      slot.dispose()
    }
  })

  it('clears state on dispose(), disposes the lane once, and ignores post-dispose calls', () => {
    const slot = new AcpSessionLaneSlot()
    const lane = makeLane('provider-1')
    const disposeSpy = vi.spyOn(lane, 'dispose')
    const firstObserver = makeObserver()
    const secondObserverFactory = vi.fn(() => makeObserver())
    const lateDeliver = vi.fn()

    slot.open({
      launch: {
        args: [],
        env: {},
        spec: {
          historyCatchUp: 'prompt-id',
          observeChildSessions: () => firstObserver
        }
      },
      lane,
      providerSessionId: 'provider-1',
      attaching: true,
      onReplayOverflow: () => {},
      now: () => 1_000
    })

    slot.dispose()
    slot.dispose()

    expect(slot.lane).toBeNull()
    expect(slot.reattaching).toBe(false)
    expect(slot.history).toBeNull()
    expect(disposeSpy).toHaveBeenCalledTimes(1)
    expect(firstObserver.dispose).toHaveBeenCalledTimes(1)

    slot.whenReady(lateDeliver)
    expect(lateDeliver).not.toHaveBeenCalled()
    expect(slot.finishLoad()).toBeNull()

    const secondLane = makeLane('provider-2')
    try {
      slot.open({
        launch: {
          args: [],
          env: {},
          spec: {
            observeChildSessions: secondObserverFactory
          }
        },
        lane: secondLane,
        providerSessionId: 'provider-2',
        attaching: false,
        onReplayOverflow: () => {},
        now: () => 2_000
      })
      expect(slot.lane).toBeNull()
      expect(secondObserverFactory).not.toHaveBeenCalled()
    } finally {
      secondLane.dispose()
    }
  })

  it('still clears slot state and disposes the lane when child observer dispose() throws', () => {
    const slot = new AcpSessionLaneSlot()
    const lane = makeLane('provider-1')
    const disposeSpy = vi.spyOn(lane, 'dispose')
    const throwingObserver = makeObserver()
    throwingObserver.dispose.mockImplementation(() => {
      throw new Error('observer teardown failed')
    })

    slot.open({
      launch: {
        args: [],
        env: {},
        spec: {
          historyCatchUp: 'prompt-id',
          observeChildSessions: () => throwingObserver
        }
      },
      lane,
      providerSessionId: 'provider-1',
      attaching: true,
      onReplayOverflow: () => {},
      now: () => 1_000
    })

    expect(() => slot.dispose()).toThrow('observer teardown failed')
    expect(slot.lane).toBeNull()
    expect(slot.reattaching).toBe(false)
    expect(slot.history).toBeNull()
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })

  it('drops queued and future whenReady callbacks if disposed before open()', () => {
    const slot = new AcpSessionLaneSlot()
    const queued = vi.fn()
    const afterDispose = vi.fn()

    slot.whenReady(queued)
    slot.dispose()
    slot.whenReady(afterDispose)

    const lane = makeLane()
    try {
      slot.open({
        launch: { args: [], env: {}, spec: {} },
        lane,
        providerSessionId: 'provider-1',
        attaching: false,
        onReplayOverflow: () => {},
        now: () => 1_000
      })
      expect(queued).not.toHaveBeenCalled()
      expect(afterDispose).not.toHaveBeenCalled()
      expect(slot.lane).toBeNull()
    } finally {
      lane.dispose()
    }
  })

  it('stops draining early callbacks if an earlier callback disposes the slot', () => {
    const slot = new AcpSessionLaneSlot()
    const second = vi.fn()
    const first = vi.fn(() => {
      slot.dispose()
    })

    slot.whenReady(first)
    slot.whenReady(second)

    const lane = makeLane()
    slot.open({
      launch: { args: [], env: {}, spec: {} },
      lane,
      providerSessionId: 'provider-1',
      attaching: false,
      onReplayOverflow: () => {},
      now: () => 1_000
    })

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    expect(slot.lane).toBeNull()
  })
})
