import { expect, it } from 'vitest'
import {
  acceptReplyPage,
  recoverOversizedReply,
  recoverParkedReply
} from './connector-reply-refused.test-fixture'

// #49372: keep journal reads bounded by page acceptance and parked replies quiet while idle.
it('reads one journal page before acceptance and two after', async () => {
  expect(await acceptReplyPage()).toEqual({ beforeAcceptance: 1, afterAcceptance: 2 })
})

it.each([
  { route: 'events', withdrawn: false },
  { route: 'events', withdrawn: true },
  { route: 'direct', withdrawn: false },
  { route: 'direct', withdrawn: true }
] as const)(
  'does no idle work for a parked $route reply after withdrawal=$withdrawn',
  async (scenario) => {
    const { parkedWork, idleWork } = await recoverParkedReply(scenario)
    expect(idleWork.reads - parkedWork.reads).toBe(0)
    expect(idleWork.direct - parkedWork.direct).toBe(0)
    expect(idleWork.requests - parkedWork.requests).toBe(0)
    expect(idleWork.compatibility - parkedWork.compatibility).toBe(0)
  }
)

it('sends one compatibility request after a 413 and none while parked', async () => {
  expect(await recoverOversizedReply()).toEqual({ beforeIdle: 1, afterIdle: 1 })
})
