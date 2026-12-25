import { afterEach, expect, it, vi } from 'vitest'
import { structuredMessageSteeringOptionsDiffer } from '#shared/agent-session/options/codex-message-compiler'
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
    appliedTurnOptions: { model: 'gpt', serviceTier: 'default' },
    catalogAccess: {
      read: () => ({
        models: [
          { id: 'other', serviceTiers: [{ value: 'fast', label: 'Fast' }] },
          { id: 'gpt', serviceTiers: [{ value: 'priority', label: 'Fast' }] }
        ]
      })
    },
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
    sessions,
    session,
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

it('uses the running model’s Fast tier for a legacy toggle and recognizes it on recheck', async () => {
  let speed = 'default'
  const turn = runningTurn(async (tier) => {
    speed = tier
  })
  const input = { ...binding, serviceTier: 'fast', legacyFast: true as const }
  const change = await updateCodexTurnServiceTier(turn.sessions, input)
  expect(change).toBeTruthy()
  expect(speed).toBe('priority')
  const live = readCodexMessageSteeringInputs(turn.session, binding)
  expect(structuredMessageSteeringOptionsDiffer(live, { fastMode: 'true' })).toBe(false)
  expect(
    structuredMessageSteeringOptionsDiffer(live, { fastMode: 'true', serviceTier: 'default' })
  ).toBe(true)
})

it('keeps an in-progress answer protected when the live speed changes and rolls back', async () => {
  const turn = runningTurn(async () => {})
  turn.session.writingAnswer = true
  const change = await turn.change('priority')
  if (!change) {
    throw new Error('expected a confirmed change')
  }
  const live = () => readCodexMessageSteeringInputs(turn.session, binding)
  expect(live()).toMatchObject({
    writingAnswer: true,
    compiler: { activeInput: { serviceTier: 'priority' } }
  })
  await change.rollback()
  expect(live()).toMatchObject({
    writingAnswer: true,
    compiler: { activeInput: { serviceTier: 'default' } }
  })
  turn.session.writingAnswer = false
  expect(live()).not.toHaveProperty('writingAnswer')
})

it('compensates a lost update reply and retries an unacknowledged restore once', async () => {
  vi.useFakeTimers()
  let speed = 'default'
  let restores = 0
  const turn = runningTurn(async (tier) => {
    speed = tier
    if (tier === 'priority' || ++restores === 1) {
      throw new CodexAppServerTimeoutError('reply lost after apply')
    }
  })
  let resumed = false
  expect(
    await turn.change('priority', () => {
      resumed = true
    })
  ).toBe(false)
  await vi.runAllTimersAsync()
  expect(resumed).toBe(true)
  expect(speed).toBe('default')
  expect(turn.waits('default')).toBe(false)
  expect(restores).toBe(2)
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

it.each(['refused', 'late', 'rejected', 'accepted'])(
  'skips a rejected speed when the overlapping change is %s',
  async (outcome) => {
    vi.useFakeTimers()
    const reply = Promise.withResolvers<void>()
    const changes: string[] = []
    let requests = 0
    const turn = runningTurn(async (tier) => {
      if (++requests === 3) {
        await reply.promise
      }
      changes.push(tier)
    })
    // A previously accepted Fast choice supersedes the turn's original Standard setting.
    expect(await turn.change('priority')).toBeTruthy()
    const first = await turn.change('default')
    if (!first) {
      throw new Error('expected Standard to apply')
    }
    const expected = outcome === 'accepted' ? 'fast' : 'priority'
    let resumed = false
    const second = turn.change(expected, () => {
      resumed = !turn.waits(expected)
    })
    if (outcome !== 'accepted') {
      await first.rollback()
    }
    expect(changes).toEqual(['priority', 'default'])
    expect(turn.waits('priority')).toBe(true)
    expect(turn.waits('default')).toBe(true)

    if (outcome === 'late') {
      await vi.runAllTimersAsync()
      expect(await second).toBe(false)
    }
    if (outcome === 'refused') {
      reply.reject(new CodexAppServerRequestError('turn/settings/update', -32600, 'refused'))
    } else {
      reply.resolve()
    }
    const change = await second
    if (outcome === 'rejected' || outcome === 'accepted') {
      if (!change) {
        throw new Error('expected Fast to apply')
      }
      // An earlier refusal must not overwrite a newer speed already accepted by Codex.
      const rejected = outcome === 'rejected' ? change : first
      await rejected.rollback()
    } else {
      expect(change).toBe(false)
    }
    await vi.runAllTimersAsync()
    expect(resumed).toBe(outcome !== 'accepted')
    expect(changes.at(-1)).toBe(expected)
    expect(turn.waits(expected)).toBe(false)
    expect(turn.waits('default')).toBe(true)
  }
)

it('rechecks the destination if the older correction is rejected during restoration', async () => {
  const reply = Promise.withResolvers<void>()
  const changes: string[] = []
  const turn = runningTurn(async (tier) => {
    changes.push(tier)
    if (changes.length === 3) {
      await reply.promise
    }
  })
  const first = await turn.change('priority')
  const second = await turn.change('default')
  if (!first || !second) {
    throw new Error('expected both changes to apply')
  }
  const restoring = second.rollback()
  expect(changes).toEqual(['priority', 'default', 'priority'])
  await first.rollback()
  reply.resolve()
  await restoring
  expect(changes).toEqual(['priority', 'default', 'priority', 'default'])
  expect(turn.waits('default')).toBe(false)
})

it('does not retry the restore or apply an earlier rollback on a replacement turn', async () => {
  const changes: string[] = []
  const turn = runningTurn(async (tier) => {
    changes.push(tier)
    if (changes.length === 3) {
      turn.activeTurnIds.delete('turn')
      turn.activeTurnIds.add('replacement')
      throw new CodexAppServerTimeoutError('lost reply')
    }
  })
  const first = await turn.change('priority')
  const second = await turn.change('default')
  if (!first || !second) {
    throw new Error('expected both changes to apply')
  }
  expect(changes).toEqual(['priority', 'default'])
  await second.rollback()
  expect(changes).toEqual(['priority', 'default', 'priority'])
  await first.rollback()
  expect(changes).toHaveLength(3)
  expect(turn.waits('default')).toBe(false)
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
