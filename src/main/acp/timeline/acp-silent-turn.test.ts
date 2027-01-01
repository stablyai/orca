import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { followAcpSilentTurn } from './acp-silent-turn'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('waits for a queued prompt turn end to leave before probing the silent continuation', async () => {
  let running = true
  let openTurnId: string | null = 'turn-1'
  const idle = Promise.withResolvers<void>()
  const leaving = Promise.withResolvers<void>()
  const streaming = vi.fn(async () => false)
  const session = {
    turns: {
      get running() {
        return running
      },
      whenIdle: vi.fn(() => idle.promise)
    },
    connection: {
      requestExtension: vi.fn(async () => false)
    },
    lane: {
      agentTurn: { reports: 0, endUnasked: vi.fn() },
      get openTurnId() {
        return openTurnId
      },
      whenTurnLeaves: vi.fn(() => leaving.promise),
      translator: { providerSessionId: 'gjc-session' },
      apply: vi.fn()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub reads only turns, connection and lane fields.
  const followed = followAcpSilentTurn(session as never, async (request) => {
    const asked = await request('_gjc/sdk/query', { query: 'context.get' })
    void asked
    return streaming()
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(session.lane.whenTurnLeaves).not.toHaveBeenCalled()
  running = false
  idle.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(session.lane.whenTurnLeaves).toHaveBeenCalledWith('turn-1')
  expect(streaming).not.toHaveBeenCalled()
  openTurnId = null
  leaving.resolve()
  await vi.advanceTimersByTimeAsync(3_000)
  await followed
  expect(streaming).toHaveBeenCalledTimes(2)
})

it('settles a silent continuation when streaming ends after delayed journal admission', async () => {
  let openTurnId: string | null = null
  const events: string[] = []
  const session = {
    turns: { running: false },
    connection: { requestExtension: async () => undefined },
    lane: {
      get openTurnId() {
        return openTurnId
      },
      backpressure: {
        get isBackpressured() {
          return openTurnId === null
        }
      },
      agentTurn: {
        reports: 0,
        restart: () => undefined,
        endUnasked: () => {
          events.push('turn settled')
          openTurnId = null
        }
      },
      translator: {
        providerSessionId: 'gjc-session',
        notification: () => [{ type: 'turn.open', turn: 'agent-turn', at: 0 }]
      },
      apply: () => {
        events.push('turn queued')
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: models the lane's queued admission boundary.
  const followed = followAcpSilentTurn(session as never, async () => openTurnId === null)
  await vi.advanceTimersByTimeAsync(0)
  expect(events).toEqual(['turn queued'])
  openTurnId = 'p:gjc-session:agent-turn'
  await vi.advanceTimersByTimeAsync(1_000)
  await followed
  expect(events).toEqual(['turn queued', 'turn settled'])
})

it('checks whether the next turn streams as soon as the prompt settles, not a poll later', async () => {
  let running = true
  const idle = Promise.withResolvers<void>()
  const streaming = vi.fn(async () => false)
  const session = {
    turns: {
      get running() {
        return running
      },
      whenIdle: vi.fn(() => idle.promise)
    },
    connection: {
      requestExtension: vi.fn(async () => false)
    },
    lane: {
      agentTurn: { reports: 0, endUnasked: vi.fn() },
      openTurnId: null,
      translator: { providerSessionId: 'gjc-session' },
      apply: vi.fn()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub reads only turns, connection and lane fields.
  const followed = followAcpSilentTurn(session as never, async (request) => {
    const asked = await request('_gjc/sdk/query', { query: 'context.get' })
    void asked
    return streaming()
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(streaming).not.toHaveBeenCalled()
  running = false
  idle.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(streaming).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(2_000)
  await followed
  expect(session.turns.whenIdle).toHaveBeenCalledWith(undefined, 'prompt')
  expect(streaming).toHaveBeenCalledTimes(2)
})
