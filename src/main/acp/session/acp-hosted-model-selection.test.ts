import { afterEach, expect, it } from 'vitest'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { openHostedChat } from './testing/acp-hosted-chat.test-fixture'

const disposals: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0).toReversed()) {
    await dispose()
  }
})

it('returns the live model after a rejected GJC pick and sends the next body on it once', async () => {
  const chat = await openHostedChat(disposals, { end: async () => undefined })
  await chat.send('first')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed']))
  expect(await chat.readModel()).toBe('gajae-code/team')

  const refusedModel = 'mockhub/alpha'
  const picked = await chat.rejectConcreteModel(refusedModel)
  expect(await chat.readModel()).toBe('gajae-code/team')
  expect(picked).toMatchObject({ ok: true, value: { options: { model: 'gajae-code/team' } } })
  expect(chat.modelWrites()).toEqual([refusedModel])
  await chat.send('next', { model: 'gajae-code/team' })
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'completed']))
  expect(chat.delivered()).toEqual(['first', 'next'])
  expect(chat.modelWrites().filter((model) => model !== 'team')).toEqual([refusedModel])
})
