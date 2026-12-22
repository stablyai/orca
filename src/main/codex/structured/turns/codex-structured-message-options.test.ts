import { afterEach, expect, it, vi } from 'vitest'
import { structuredMessageSteeringOptionsDiffer } from '../../../../shared/agent-session/options/codex-message-compiler'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-request-error'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  readCodexMessageSteeringInputs,
  updateCodexTurnServiceTier
} from './codex-structured-message-options'

const binding = { sessionId: 'chat', fence: 1, acquisitionGeneration: 'child', turnId: 'turn' }

function runningTurn(apply: (tier: string) => Promise<void>) {
  const activeTurnIds = new Set(['turn'])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only live binding and option fields are read.
  const session = {
    ...binding,
    threadId: 'thread',
    activeTurnIds,
    appliedTurnInputOptions: { serviceTier: 'default' },
    options: new Map(),
    connection: {
      closed: false,
      request: async (_method: string, params: { serviceTier: string }) => {
        await apply(params.serviceTier)
        return { status: 'applied' }
      }
    }
  } as unknown as CodexSession
  const sessions = new Map([['chat', session]])
  return {
    activeTurnIds,
    change: (serviceTier: string) =>
      updateCodexTurnServiceTier(sessions, { ...binding, serviceTier }),
    waits: (serviceTier: string) =>
      structuredMessageSteeringOptionsDiffer(readCodexMessageSteeringInputs(session, binding), {
        serviceTier
      })
  }
}

afterEach(() => {
  vi.useRealTimers()
})

it('blocks both speeds until a late change has been undone on the same turn', async () => {
  vi.useFakeTimers()
  const reply = Promise.withResolvers<void>()
  const restored = Promise.withResolvers<void>()
  let speed = 'default'
  const turn = runningTurn(async (tier) => {
    speed = tier
    await (tier === 'priority' ? reply.promise : restored.promise)
  })
  const change = turn.change('priority')
  await vi.runAllTimersAsync()
  expect(await change).toBe(false)
  expect(speed).toBe('priority')
  expect(turn.waits('default')).toBe(true)
  expect(turn.waits('priority')).toBe(true)

  reply.resolve()
  await vi.runAllTimersAsync()
  expect(speed).toBe('default')
  expect(turn.waits('default')).toBe(true)
  restored.resolve()
  await vi.runAllTimersAsync()
  expect(turn.waits('default')).toBe(false)
  expect(turn.waits('priority')).toBe(true)
})

it('keeps an unconfirmed rollback isolated to its turn', async () => {
  const turn = runningTurn(async (tier) => {
    if (tier === 'default') {
      throw new CodexAppServerTimeoutError('lost reply')
    }
  })
  const change = await turn.change('priority')
  if (!change) {
    throw new Error('expected a speed change')
  }
  await change.rollback()
  expect(turn.waits('priority')).toBe(true)
  expect(turn.waits('default')).toBe(true)
  turn.activeTurnIds.delete('turn')
  turn.activeTurnIds.add('next')
  expect(turn.waits('default')).toBe(false)
})
