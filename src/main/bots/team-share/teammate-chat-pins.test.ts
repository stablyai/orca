// A person's pinned chats are their own and kept on the agent's host, through the real dispatcher,
// runtime, profile store and chat store.
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { B, C, O, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { physicalReload } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'

afterEach(settleTeammateRig)

const { botId } = TEAMMATE
const Tree = z.looseObject({
  chats: z.array(z.looseObject({ chatId: z.string(), pinned: z.boolean().optional() }))
})
type Rig = Awaited<ReturnType<typeof rig>>
const pin = (r: Rig, device: string, chatId: string, pinned = true) =>
  r.call(device, 'bots.chats.pin', { botId, chatId, pinned })
const pinsOf = async (r: Rig, device: string) =>
  Tree.parse(await r.call(device, 'bots.chatTree', { botId }))
    .chats.filter((chat) => chat.pinned)
    .map((chat) => chat.chatId)
    .toSorted()

it('keeps each person’s pins apart, the same on all their devices, and through a restart', async () => {
  const r = await rig()
  await pin(r, 'owner-desk', O)
  await pin(r, 'owner-desk', B)
  await pin(r, 'mate-desk', C)
  await pin(r, 'owner-phone', B, false)

  const everyone = async (of: Rig) => ({
    ownerDesk: await pinsOf(of, 'owner-desk'),
    ownerPhone: await pinsOf(of, 'owner-phone'),
    mateDesk: await pinsOf(of, 'mate-desk'),
    matePhone: await pinsOf(of, 'mate-phone'),
    other: await pinsOf(of, 'other-desk')
  })
  const expected = { ownerDesk: [O], ownerPhone: [O], mateDesk: [C], matePhone: [C], other: [] }
  expect(await everyone(r)).toEqual(expected)
  expect(await everyone(await rig({ opened: await physicalReload(r) }))).toEqual(expected)
})

it('drops a deleted chat from everyone’s pins, and refuses a chat that is not the agent’s', async () => {
  const r = await rig()
  await pin(r, 'owner-desk', B)
  await pin(r, 'mate-desk', B)
  await pin(r, 'mate-desk', C)
  await r.call('owner-desk', 'agentSession.delete', { sessionId: B })
  expect(r.profile.getBots()[0]?.chatPins).toEqual({
    owner: [],
    [`account:${TEAMMATE.accountId}`]: [C]
  })
  const stray = { botId, chatId: 'not-a-chat', pinned: true }
  expect((await r.send('owner-desk', 'bots.chats.pin', stray)).ok).toBe(false)
})

it('takes a pin only for a chat whose row offers one, and an unpin for any', async () => {
  const r = await rig({ firstOpen: true })
  await r.list('mate-desk')
  const home = r.homeOf()
  expect(home).toEqual(expect.any(String))
  const send = (chatId: string | null, pinned: boolean) =>
    r.send('mate-desk', 'bots.chats.pin', { botId, chatId, pinned })
  expect((await send(home, true)).ok).toBe(false)
  expect((await send(C, true)).ok).toBe(true)
  expect((await send('not-a-chat', false)).ok).toBe(true)
  expect(await pinsOf(r, 'mate-desk')).toEqual([C])
})
