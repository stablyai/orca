import { afterEach, expect, it, vi } from 'vitest'
import { structuredMessageSteeringOptionsDiffer } from '../../../../shared/agent-session/options/codex-message-compiler'
import {
  CodexAppServerRequestError,
  CodexAppServerTimeoutError
} from '../../app-server/codex-app-server-request-error'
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
    change: (serviceTier: string, onTierRestored?: () => void) =>
      updateCodexTurnServiceTier(sessions, { ...binding, serviceTier, onTierRestored }),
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
  let resumed = false
  const change = turn.change('priority', () => {
    resumed = !turn.waits('default')
  })
  await vi.runAllTimersAsync()
  expect(await change).toBe(false)
  expect(speed).toBe('priority')
  expect(turn.waits('default')).toBe(true)
  expect(turn.waits('priority')).toBe(true)

  reply.resolve()
  await vi.runAllTimersAsync()
  expect(speed).toBe('default')
  expect(turn.waits('default')).toBe(true)
  expect(resumed).toBe(false)
  restored.resolve()
  await vi.runAllTimersAsync()
  expect(resumed).toBe(true)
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

it('resumes the original speed after a late refusal with no intervening journal write', async () => {
  vi.useFakeTimers()
  const reply = Promise.withResolvers<void>()
  const turn = runningTurn(() => reply.promise)
  let resumed = false
  const change = turn.change('priority', () => {
    resumed = !turn.waits('default')
  })
  await vi.runAllTimersAsync()
  expect(await change).toBe(false)
  expect(turn.waits('default')).toBe(true)
  expect(resumed).toBe(false)
  reply.reject(new CodexAppServerRequestError('turn/settings/update', -32600, 'disabled'))
  await vi.runAllTimersAsync()
  expect(resumed).toBe(true)
  expect(turn.waits('priority')).toBe(true)
})
