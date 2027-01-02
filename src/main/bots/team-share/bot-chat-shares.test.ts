// A chat shared with a Member opens that chat to them and nothing else, and closes again when it is taken
// back. What this catches is somebody reading a chat nobody shared with them, or no longer does.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageNotOwedError
} from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredWorkerIdentities } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { endChatSharesOfFormerTeammates } from './bot-chat-share-changes'
import {
  matesComputer,
  NOW,
  refusedAsMember,
  rig,
  rolesOf,
  saveTeam,
  setLevel,
  team,
  type Rig
} from './team-member-rig.test-support'
import { setBotShareOutside } from '#shared/bots/sharing/bot-team-shares'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { placeWorker, sessionCreator } from './home-worker-start.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { B, O, OTHER, rig as rigByHand, TEAMMATE } from './teammate-tabs.test-support'

vi.mock('#shared/bots/sharing/bot-chat-sharing-release', () => ({
  isBotChatSharingReleased: () => true
}))
const levels = vi.hoisted(() => ({ released: false }))
vi.mock('#shared/bots/sharing/bot-levels-release', () => ({
  isBotLevelsReleased: () => levels.released
}))
withTeamSharingOn()
afterEach(() => {
  levels.released = false
})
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
/** Leaves a message of each waiting in a chat, `owner` typing at the host; answers whose still wait. */
async function messagesWaiting(r: Rig, chatId: string, from: readonly string[]) {
  const { queuedMessages } = (await r.host.conversation(chatId)).journal
  for (const id of from) {
    await queuedMessages.insert({
      messageId: id,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Later' }],
        typedBy:
          id === 'owner'
            ? { by: 'host' }
            : { by: 'device', deviceId: `device-${id}`, accountId: id, share: true }
      }
    })
  }
  return async () =>
    (await queuedMessages.list())
      .filter(({ state }) => state === 'waiting')
      .map(({ messageId }) => messageId)
}
const envelope = (sessionId: string, clientOperationId: string) => ({
  sessionId,
  clientOperationId,
  expectedRuntimeFence: 1,
  payloadFingerprint: 'a'.repeat(64)
})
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
  ).toMatchObject({
    ok: false,
    error: { message: 'Only the person who started this chat can share it.' }
  })

  // Every message names the chat's agent; naming another one would change the chat.
  const { provider } = r.host.deps.store.getRecord(O)!
  const send = (agent: string) =>
    mate.call('agentSession.send', {
      envelope: envelope(O, `op-${agent}`),
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] },
      targetSelection: { agent }
    })
  expect(await send(provider)).not.toMatchObject({
    error: { code: expect.stringMatching(/forbidden|invalid_argument/) }
  })
  expect(await send(provider === 'codex' ? 'claude' : 'codex')).toMatchObject(refusedAsMember)

  const watching = await mate.open('agentSession.subscribeStatus', null)
  expect(watching.answers[0]).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(JSON.stringify(watching.answers)).toContain(O))
  expect(watching.closed).toBe(false)
  expect(await shareAs(r, 'owner-desk', O, [])).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(watching.closed).toBe(true))
  expect(await seenByMate(r)).toEqual(nowhere)
  expect(savedShares(r)).toEqual([])
})

// A wrong reason would tell somebody of a chat that they never had, or that it was taken from them.
it('names a chat as taken back only to a Member who had it, until it is shared with them again', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  const list = async (device: string) => JSON.stringify(await r.list(device))
  await shareAs(r, 'owner-desk', O, [accountId])
  await r.reveal('mate-member', O)
  expect(await list('mate-member')).toContain(O)
  expect(await list('mate-member')).not.toContain('chatsTakenBack')
  await shareAs(r, 'owner-desk', O, [])
  const takenBack = `"chatsTakenBack":["${O}"]`
  const after = await list('mate-member')
  expect(after).toContain(takenBack)
  expect(after.replace(takenBack, '')).not.toContain(O)
  expect(await list('other-desk')).not.toContain('chatsTakenBack')
  await shareAs(r, 'owner-desk', O, [accountId])
  expect(await list('mate-member')).not.toContain('chatsTakenBack')
  // An Admin sees every chat, so losing one is no news of theirs.
  await shareAs(r, 'owner-desk', O, [])
  await saveTeam(r, team('admin'))
  expect(await list('mate-member')).toContain(O)
  expect(await list('mate-member')).not.toContain('chatsTakenBack')
  // And no reason is left over from before they saw it all.
  await endChatSharesOfFormerTeammates(r.runtime)
  await saveTeam(r, team('member'))
  expect(await list('mate-member')).not.toContain(O)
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
  const acme = team('member')
  const other = { accountId: OTHER.accountId, email: 'other@example.com', role: 'member' as const }
  await saveTeam(r, { ...acme, people: [...acme.people, other] })
  // B is Mate's. Other has the bot through the team too, so is a Member.
  const { records } = r.runtime.parts.bots
  await records.update(botId, ({ shares = [] }) => ({
    shares: shares.map((one) =>
      one.kind === 'account' && one.accountId === OTHER.accountId
        ? { ...one, shareId: 'team-key-1-other', level: undefined }
        : one
    )
  }))
  await shareAs(r, 'mate-desk', B, [], true)
  const waiting = await messagesWaiting(r, B, [accountId, OTHER.accountId])
  const lost: string[] = []
  r.runtime.parts.bots.onChatSharesChanged((change) => lost.push(...change.lost))
  const share = async (everyone: boolean, accountIds: string[]) => {
    expect(await shareAs(r, 'mate-desk', B, accountIds, everyone)).toMatchObject({ ok: true })
    return waiting()
  }
  expect(await share(true, [])).toEqual([accountId, OTHER.accountId])
  expect(await share(false, [OTHER.accountId])).toEqual([accountId, OTHER.accountId])
  expect(await share(true, [])).toEqual([accountId, OTHER.accountId])
  expect(await share(false, [])).toEqual([accountId])
  // Nor is their connection closed.
  expect(lost).toEqual([OTHER.accountId])
})

it.each([
  [
    'the bot',
    async (r: Rig) => {
      await r.runtime.parts.bots.records.update(botId, ({ shares = [] }) => ({
        shares: shares.filter((one) => one.kind !== 'account' || one.accountId !== accountId)
      }))
    }
  ],
  ['their place on the team', (r: Rig) => saveTeam(r, team(null))]
])('ends at once what somebody who loses %s has of shared chats', async (_what, lose) => {
  const r = await rig()
  await saveTeam(r, team('member'))
  await matesComputer(r)
  await shareAs(r, 'owner-desk', O, [], true)
  await shareAs(r, 'mate-desk', B, [OTHER.accountId])
  const waiting = await messagesWaiting(r, O, ['owner', accountId, OTHER.accountId])
  const lost: string[] = []
  r.runtime.parts.bots.onChatSharesChanged((change) => lost.push(...change.lost))
  await lose(r)
  // O stays shared with everyone who still has the bot; B was theirs, so Other's goes with it.
  expect(lost).toEqual([OTHER.accountId])
  expect(savedShares(r).map(({ sessionId }) => sessionId)).toEqual([O])
  await vi.waitFor(async () => expect(await waiting()).toEqual(['owner', OTHER.accountId]))
  expect(await shareAs(r, 'owner-desk', O, [accountId])).toMatchObject({ ok: false })
})

it('takes nothing back from people who only wait for their team to be read again', async () => {
  const r = await rig()
  await saveTeam(r, team('admin'))
  await matesComputer(r)
  // An Admin writes in any chat, so Mate's message waits in one shared with Other alone.
  await shareAs(r, 'owner-desk', O, [OTHER.accountId])
  const waiting = await messagesWaiting(r, O, [accountId])
  const twoHours = 2 * 60 * 60 * 1000
  await saveTeam(r, team('admin', NOW - twoHours))
  expect(rolesOf(r).accessOf(TEAMMATE)).toBe('paused')
  await endChatSharesOfFormerTeammates(r.runtime)
  expect(await waiting()).toEqual([accountId])
  await saveTeam(r, team(null))
  await vi.waitFor(async () => expect(await waiting()).toEqual([]))
})

it('stops what an Admin has waiting once they are the bot’s first Member, its teams unreadable too', async () => {
  levels.released = true
  const r = await rigByHand()
  const roles = rolesOf(r)
  // Nobody is a Member yet, and still their messages say whose they are.
  expect([roles.someMember(botId), roles.marksAuthors(botId)]).toEqual([false, true])
  const askAs = (typedBy: AgentJournalTypedBy, chat: string = O) =>
    r.host.deps.assertQueuedMessageAllowed!(chat, 'message-1', typedBy)
  const ask = () => askAs({ by: 'device', deviceId: 'device-1', accountId, share: true })
  // As 1.4.329 saved it: only that it is another account's than the owner's.
  const older = { by: 'device', deviceId: 'device-1', accountId, own: false } as const
  const ownersOther = { ...older, accountId: 'usr_owners_other' }
  expect(ask).not.toThrow()
  expect(() => askAs(older)).not.toThrow()
  writeFileSync(join(getProfileUserDataPath(), 'bot-share-roles.json'), 'not json')
  Reflect.set(roles, 'loaded', null)
  await setLevel(r, 'member')
  expect(roles.readable()).toBe(false)
  expect(ask).toThrow(QueuedMessageNotOwedError)
  expect(() => askAs(older)).toThrow(QueuedMessageNotOwedError)
  expect(() => askAs(older, B)).not.toThrow()
  expect(() => askAs(ownersOther)).not.toThrow()
})

it('shares a chat again only once what waits of the earlier time is gone', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  await shareAs(r, 'owner-desk', O, [accountId])
  const waiting = await messagesWaiting(r, O, ['owner', accountId])
  const { queuedMessages } = (await r.host.conversation(O)).journal
  const withdraw = vi.spyOn(queuedMessages, 'withdraw').mockRejectedValue(new Error('disk is full'))
  expect(await shareAs(r, 'owner-desk', O, [])).toMatchObject({ ok: true })
  expect(await shareAs(r, 'owner-desk', O, [accountId])).toMatchObject({ ok: false })
  expect(savedShares(r)).toEqual([])
  expect(await waiting()).toEqual(['owner', accountId])

  withdraw.mockRestore()
  expect(await shareAs(r, 'owner-desk', O, [accountId])).toMatchObject({ ok: true })
  expect(await waiting()).toEqual(['owner'])

  // Stopped while a wider share waits for the same: the stop counts.
  const list = queuedMessages.list.bind(queuedMessages)
  let goOn = (): void => {}
  const looking = vi.spyOn(queuedMessages, 'list').mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => (goOn = resolve))
    return list()
  })
  // Instead of Mate, so nobody has it during the wait and the stop finds nothing to change.
  const wider = shareAs(r, 'owner-desk', O, [OTHER.accountId])
  await vi.waitFor(() => expect(looking).toHaveBeenCalled())
  const queued = vi.spyOn(r.host, 'serialize')
  const stopped = shareAs(r, 'owner-desk', O, [])
  // The stop was asked for, and waits behind the same look.
  await vi.waitFor(() => expect(queued).toHaveBeenCalled())
  expect(savedShares(r)).toEqual([])
  goOn()
  expect(await wider).toMatchObject({ ok: false })
  expect(await stopped).toMatchObject({ ok: true })
  expect(savedShares(r)).toEqual([])
})

it('lets a waiting message run only while its author may be in the chat, in a worker of it too', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  const { worker, bind } = await placeWorker(r, sessionCreator(O), r.home)
  bind()
  // What the chats' host asks right before it hands a waiting message over.
  const mayRun = (sessionId: string) => {
    const typedBy = { by: 'device', deviceId: 'device-1', accountId, share: true } as const
    try {
      r.host.deps.assertQueuedMessageAllowed!(sessionId, 'message-1', typedBy)
      return true
    } catch (error) {
      expect(error).toBeInstanceOf(QueuedMessageNotOwedError)
      return false
    }
  }
  const chats = () => [O, worker.sessionId, B].map(mayRun)
  expect(chats()).toEqual([false, false, true])
  await shareAs(r, 'owner-desk', O, [accountId])
  expect(chats()).toEqual([true, true, true])
  await shareAs(r, 'owner-desk', O, [])
  expect(chats()).toEqual([false, false, true])
  await saveTeam(r, team('admin'))
  expect(chats()).toEqual([true, true, true])
  await saveTeam(r, team('admin', NOW - 2 * 60 * 60 * 1000))
  expect(chats()).toEqual([true, true, true])
  // A store that is closed or not loaded has no answer, for their own chat either.
  await saveTeam(r, team('member'))
  const store = vi
    .spyOn(r.runtime.parts.orchestration, 'getExistingOrchestrationDb')
    .mockReturnValue(null)
  const typed = { by: 'device', deviceId: 'device-1', accountId, share: true } as const
  for (const sessionId of [O, B]) {
    expect(() => r.host.deps.assertQueuedMessageAllowed!(sessionId, 'message-1', typed)).toThrow(
      QueuedMessageAdmissionUnavailableError
    )
  }
  store.mockRestore()
  await saveTeam(r, team(null))
  expect(chats()).toEqual([false, false, false])

  // Nothing is looked up for anybody else's, and a look that fails means later.
  const roles = vi.spyOn(rolesOf(r), 'accessOf').mockImplementation(() => {
    throw new Error('not readable now')
  })
  const ask = (typedBy?: AgentJournalTypedBy) => () =>
    r.host.deps.assertQueuedMessageAllowed!(O, 'message-1', typedBy)
  for (const typedBy of [
    undefined,
    { by: 'host' },
    { by: 'agent', share: true },
    { by: 'device', deviceId: 'owners-phone', accountId: 'usr_owner' }
  ] as const) {
    expect(ask(typedBy)).not.toThrow()
  }
  expect(roles).not.toHaveBeenCalled()
  expect(ask({ by: 'device', deviceId: 'device-1', accountId, share: true })).toThrow(
    QueuedMessageAdmissionUnavailableError
  )
  roles.mockRestore()
})

it('never lets a Member send the messages others have waiting by lifting a pause', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  await shareAs(r, 'owner-desk', O, [accountId])
  const mate = await matesComputer(r)
  const { journal } = await r.host.conversation(O)
  await messagesWaiting(r, O, ['owner', accountId])
  await journal.markQueueReopen(1, 'close')
  const resume = (op: string) =>
    mate.call('agentSession.queuedMessagesResume', { envelope: envelope(O, op) })
  expect(await resume('op-1')).toMatchObject(refusedAsMember)
  expect(await journal.queuedMessages.pauses()).toHaveLength(1)
  await journal.queuedMessages.withdraw(['owner'], undefined, true)
  expect(await resume('op-2')).not.toMatchObject(refusedAsMember)
})

it('opens the chats after a restart before it asks what a Member may do in one', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  await shareAs(r, 'owner-desk', O, [accountId])
  const mate = await matesComputer(r)
  await messagesWaiting(r, O, [accountId])
  const { provider } = r.host.deps.store.getRecord(O)!
  const calls: [string, object][] = [
    ['queuedMessageDelete', { messageId: accountId }],
    [
      'send',
      {
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] },
        targetSelection: { agent: provider }
      }
    ]
  ]
  vi.spyOn(r.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockImplementation(
    async () => {
      setStructuredAgentSessionHost(r.host)
    }
  )
  for (const [method, params] of calls) {
    setStructuredAgentSessionHost(null)
    expect(
      await mate.call(`agentSession.${method}`, { envelope: envelope(O, method), ...params }),
      method
    ).not.toMatchObject(refusedAsMember)
  }
})

it('tells a Member nothing of a chat they don’t see by how it refuses a message', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  const mate = await matesComputer(r)
  const answers: unknown[] = []
  for (const [chatId, agent] of [
    [O, 'claude'],
    [O, 'codex'],
    ['no-such-chat', 'claude']
  ] as const) {
    const answer = await mate.call('agentSession.send', {
      envelope: envelope(chatId, `op-${agent}`),
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Hi' }] },
      targetSelection: { agent }
    })
    answers.push(answer.ok ? 'sent' : answer.error)
  }
  expect(['claude', 'codex']).toContain(r.host.deps.store.getRecord(O)!.provider)
  expect(answers[0]).toMatchObject({ code: 'forbidden' })
  expect(answers).toEqual([answers[0], answers[0], answers[0]])
})

// A reader that never hears of the move writes to a chat that takes nothing.
it('tells a reader with a limited view that a chat is being moved, and not where', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  const subscribe = r.host.subscribeStatus.bind(r.host)
  const moved = {
    movedTo: {
      state: 'locked' as const,
      label: 'next-label',
      workspaceId: 'there',
      installationId: 'next-installation',
      sessionId: 'next-chat'
    },
    movedFrom: 'earlier-chat'
  }
  vi.spyOn(r.host, 'subscribeStatus').mockImplementation((options) =>
    subscribe({
      ...options,
      emit: (event, part) => {
        if (event.type !== 'snapshot') {
          return options.emit(event, part)
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only whose chat it is
        const session = { sessionId: B, agent: 'claude', latestPrompt: 'hi', ...moved } as never
        const conversationNames = [{ sessionId: B, conversationName: 'Plan', ...moved }]
        options.emit({ ...event, sessions: [session], conversationNames }, part)
        options.emit({ type: 'status', session }, part)
      }
    })
  )
  const mate = await matesComputer(r)
  const { answers } = await mate.open('agentSession.subscribeStatus', null)
  await vi.waitFor(() => expect(JSON.stringify(answers)).toContain('"type":"status"'))
  const status = expect.objectContaining({ sessionId: B, latestPrompt: 'hi', moveState: 'locked' })
  const name = { sessionId: B, conversationName: 'Plan', moveState: 'locked' }
  const snapshot = { type: 'snapshot', sessions: [status], conversationNames: [name] }
  for (const result of [expect.objectContaining(snapshot), { type: 'status', session: status }]) {
    expect(answers).toContainEqual(expect.objectContaining({ result }))
  }
  expect(JSON.stringify(answers)).not.toMatch(/next-label|next-installation|next-chat|earlier-chat/)
})

it('loses what they have open while they are outside the team, and has the bot again after', async () => {
  const r = await rigByHand()
  startTerminalsOnTheHost(r)
  const rule = (isOn: boolean) => {
    setBotShareOutside((person) => isOn && person.accountId === accountId)
    rolesOf(r).followTeamRule()
  }
  onTestFinished(() => setBotShareOutside(null))
  const mate = await matesComputer(r)
  const { terminal } = await openTerminal(r, 'mate-desk')
  const open = await mate.open('terminal.subscribe', { terminal })
  expect(open.closed).toBe(false)

  rule(true)
  await vi.waitFor(() => expect(open.closed).toBe(true))
  expect(rolesOf(r).accessOf(TEAMMATE)).toBe('none')
  await expect(mate.call('bots.list')).rejects.toThrow('rejected the pairing')

  rule(false)
  expect(await mate.call('bots.list')).toMatchObject({ ok: true })
})
