// A chat shared with a Member opens that chat to them and nothing else, and closes again when it is taken
// back. What this catches is somebody reading a chat nobody shared with them, or no longer does.
import { afterEach, expect, it, vi } from 'vitest'
import { structuredWorkerIdentities } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  matesComputer,
  refusedAsMember,
  rig,
  saveTeam,
  team,
  type Rig
} from './team-member-rig.test-support'
import { placeWorker, sessionCreator } from './home-worker-start.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { B, O, OTHER, TEAMMATE } from './teammate-tabs.test-support'

withTeamSharingOn()
afterEach(() => structuredWorkerIdentities.clear())
const { botId, accountId } = TEAMMATE

const savedShares = (r: Rig) =>
  r.runtime.parts.orchestration.getOrchestrationDb().botChatShares.listEveryBotChatShare()
/** O is the owner's chat, B is Mate's. */
const shareAs = (r: Rig, device: string, chatId: string, accountIds: string[], everyone = false) =>
  r.send(device, 'bots.chats.share', { botId, chatId, everyone, accountIds })

/** Where Mate, a Member, meets the owner's chat on a connection of their own. */
async function seenByMate(r: Rig) {
  const mate = await matesComputer(r)
  const lists: [string, object][] = [
    ['bots.chats', { botId, all: true }],
    ['bots.chatTree', { botId }],
    ['bots.chats.search', { botId, query: 'e' }]
  ]
  const answers: unknown[] = []
  for (const [method, params] of lists) {
    answers.push(await mate.call(method, params))
  }
  const opened = await mate.call('agentSession.history', { sessionId: O, direction: 'tail' })
  return { listed: answers.map((answer) => JSON.stringify(answer).includes(O)), opened: opened.ok }
}
const everywhere = { listed: [true, true, true], opened: true }
const nowhere = { listed: [false, false, false], opened: false }

it('opens the chat to a Member while it is shared, and ends what they have open of it after', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  expect(await seenByMate(r)).toEqual(nowhere)
  expect(await shareAs(r, 'owner-desk', O, [accountId])).toMatchObject({ ok: true })
  expect(await seenByMate(r)).toEqual(everywhere)
  const mate = await matesComputer(r)
  expect(JSON.stringify(await mate.call('bots.chatTree', { botId }))).toContain(
    `"sharedWith":{"people":[{"accountId":"${accountId}"`
  )
  // Reading and writing came with it, managing the chat did not.
  for (const [method, params] of [
    ['agentSession.rename', { sessionId: O, name: 'Mine' }],
    ['agentSession.delete', { sessionId: O }]
  ] as const) {
    expect(await mate.call(method, params), method).toMatchObject(refusedAsMember)
  }
  expect(
    await mate.call('bots.chats.share', { botId, chatId: O, everyone: true, accountIds: [] })
  ).toMatchObject({ ok: false, error: { message: 'Only who started this chat can share it.' } })

  // Every message names the chat's agent; naming another one would change the chat.
  const { provider } = r.host.deps.store.getRecord(O)!
  const send = (agent: string) =>
    mate.call('agentSession.send', {
      envelope: {
        sessionId: O,
        clientOperationId: `op-${agent}`,
        expectedRuntimeFence: 1,
        payloadFingerprint: 'a'.repeat(64)
      },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] },
      targetSelection: { agent }
    })
  expect(await send(provider)).not.toMatchObject({
    error: { code: expect.stringMatching(/forbidden|invalid_argument/) }
  })
  expect(await send(provider === 'codex' ? 'claude' : 'codex')).toMatchObject(refusedAsMember)

  const watching = await mate.open('agentSession.subscribeStatus', null)
  expect(watching.answers[0]).toMatchObject({ ok: true })
  expect(watching.closed).toBe(false)
  expect(await shareAs(r, 'owner-desk', O, [])).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(watching.closed).toBe(true))
  expect(await seenByMate(r)).toEqual(nowhere)
  expect(savedShares(r)).toEqual([])
})

it('counts for everyone who has the bot, and not again for somebody who lost it', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  expect(await shareAs(r, 'owner-desk', O, [], true)).toMatchObject({ ok: true })
  expect(await seenByMate(r)).toEqual(everywhere)
  expect(await shareAs(r, 'owner-desk', O, [accountId])).toMatchObject({ ok: true })
  const { records } = r.runtime.parts.bots
  const shares = records.list().find(({ id }) => id === botId)!.shares!
  await records.update(botId, {
    shares: shares.filter((one) => one.kind !== 'account' || one.accountId !== accountId)
  })
  await vi.waitFor(() => expect(savedShares(r)).toEqual([]))
  await records.update(botId, { shares })
  expect(await seenByMate(r)).toEqual(nowhere)
})

it('lets a person share only their own chats, with people who have the bot', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  const mate = await matesComputer(r)
  const share = (chatId: string, accountIds: string[]) =>
    mate.call('bots.chats.share', { botId, chatId, everyone: false, accountIds })
  expect(await share(B, ['usr_stranger'])).toMatchObject({ ok: false })
  expect(await share(O, [OTHER.accountId])).toMatchObject({ ok: false })
  expect(savedShares(r)).toEqual([])
  expect(await share(B, [OTHER.accountId])).toMatchObject({ ok: true })
  // The bot's owner takes it back, and adds nobody.
  expect(await shareAs(r, 'owner-desk', B, [], true)).toMatchObject({ ok: false })
  expect(await shareAs(r, 'owner-desk', B, [])).toMatchObject({ ok: true })
  expect(savedShares(r)).toEqual([])
})

it('opens the workers of a shared chat with it', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  const { worker, bind } = await placeWorker(r, sessionCreator(O), r.home)
  bind()
  const mateOpens = async () => {
    const mate = await matesComputer(r)
    const read = { sessionId: worker.sessionId, direction: 'tail' }
    return (await mate.call('agentSession.history', read)).ok
  }
  expect(await mateOpens()).toBe(false)
  await shareAs(r, 'owner-desk', O, [accountId])
  expect(await mateOpens()).toBe(true)
  await shareAs(r, 'owner-desk', O, [])
  expect(await mateOpens()).toBe(false)
})

it('takes back the waiting messages of who loses the chat, never those of who shared it', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  // B is Mate's. Other has the bot through the team too, so is a Member.
  const { records } = r.runtime.parts.bots
  await records.update(botId, ({ shares = [] }) => ({
    shares: shares.map((one) =>
      one.kind === 'account' && one.accountId === OTHER.accountId
        ? { ...one, shareId: 'team-key-1-other' }
        : one
    )
  }))
  const { queuedMessages } = (await r.host.conversation(B)).journal
  for (const id of [accountId, OTHER.accountId]) {
    await queuedMessages.insert({
      messageId: id,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Later' }],
        typedBy: { by: 'device', deviceId: `device-${id}`, accountId: id }
      }
    })
  }
  const share = async (everyone: boolean, accountIds: string[]) => {
    expect(await shareAs(r, 'mate-desk', B, accountIds, everyone)).toMatchObject({ ok: true })
    return (await queuedMessages.list())
      .filter(({ state }) => state === 'waiting')
      .map(({ messageId }) => messageId)
  }
  expect(await share(true, [])).toEqual([accountId, OTHER.accountId])
  expect(await share(false, [OTHER.accountId])).toEqual([accountId, OTHER.accountId])
  expect(await share(true, [])).toEqual([accountId, OTHER.accountId])
  expect(await share(false, [])).toEqual([accountId])
})
