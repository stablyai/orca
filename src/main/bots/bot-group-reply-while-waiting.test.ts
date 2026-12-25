import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_THREAD } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { subscribeTurnContextFeeds } from '../runtime/agent-session/installation/structured-agent-session-turn-context-feeds'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { room, setup } from './bot-group-recovery.test-fixture'

const holder: { host?: () => StructuredAgentSessionHost } = vi.hoisted(() => ({}))
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => holder.host!()
}))

const SESSION = 'bot-group-member-scout'
const ANSWER = 'The build is ready. @Sage please review it.'

/** Scout, on a real session host with a scripted agent, is mid-answer in a room it shares with Sage. */
async function answering() {
  const bots = ['Scout', 'Sage'].map((name) => ({
    id: name.toLowerCase(),
    name,
    avatar: null,
    agent: 'claude',
    hostId: 'local',
    paused: false
  }))
  const { groups, store } = setup({
    bots: { assertEnabled() {}, enabled: () => true, list: () => bots },
    ensureStructuredAgentSessionHost: async () => {}
  })
  const rig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    agent: 'claude',
    wrapAdapter: (scripted) => ({ ...scripted, steeringMode: () => 'inject' })
  })
  onTestFinished(() => rig.dispose())
  holder.host = () => rig.host
  const group = {
    ...room(),
    replyMode: { kind: 'mentions' as const },
    members: bots.map(({ id }) => ({ botId: id, sessionId: `bot-group-member-${id}` }))
  }
  store.put(group)
  const settled: Promise<unknown>[] = []
  const unread: string[] = []
  subscribeTurnContextFeeds(
    rig.host,
    {
      turnReplied: (sessionId, turnId, _readItems, placed) => {
        const markUnread = () => void unread.push(turnId)
        settled.push(noteBotGroupMemberReply(groups.runtime, sessionId, turnId, markUnread, placed))
      }
    },
    async () => {}
  )
  const post = async (text: string) => {
    const { id } = await groups.send({
      groupId: group.id,
      messageId: randomUUID(),
      followUps: 'steer',
      text,
      revision: store.get(group.id).revision
    })
    const question = store.message(id)!.turns[0]?.operationId ?? ''
    const read = () =>
      store.operationMessage(question)!.turns.find((turn) => turn.operationId === question)!
    return {
      read,
      get id() {
        return read().operationId
      }
    }
  }
  const key = (uuid: string) => ({ provider: 'claude' as const, sessionId: HOST_TEST_THREAD, uuid })
  const turn = (turnId: string, operationId: string, ended = false) =>
    rig.providerEvents().appendItem(
      key(turnId),
      {
        kind: 'turn',
        turnId,
        ...(ended ? { state: 'completed', outcome: 'success' } : { state: 'running' }),
        userItemId: agentJournalSubmissionKey(operationId)
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  const flush = async () => {
    rig.providerEvents().publish()
    await rig.host.flushStreamedEvents(SESSION)
  }
  const asked = await post('@Scout Is the build ready?')
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(1))
  turn('answer', asked.id)
  await flush()
  await rig.settleAccepted(asked.id, 'answer')
  const { snapshot } = await (
    await rig.host.journalReads(SESSION)
  ).operationWindow({
    turnIds: ['answer']
  })
  rig.providerEvents().appendItem(
    key('words'),
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: ANSWER }] },
    {
      turnScope: {
        kind: 'turn',
        turnItemId: snapshot.items.find(({ body }) => body.kind === 'turn')!.itemId
      }
    }
  )
  await flush()
  return { rig, groups, store, asked, post, turn, flush, settled, unread }
}

it('saves an answer that ended while a follow-up waited, below what came since, and wakes who it names', async () => {
  const { rig, groups, store, asked, post, turn, flush, settled } = await answering()
  const latest = () => store.listing()[0]!.latest?.text
  // Another reply's failed save starts recovery as soon as this one's place is saved.
  const recoveries: Promise<void>[] = []
  const reserve = groups.store.reserveReplyIntent.bind(groups.store)
  vi.spyOn(groups.store, 'reserveReplyIntent').mockImplementation((...args) => {
    const intent = reserve(...args)
    recoveries.push(resumeBotGroupReplies(groups, () => true, false))
    return intent
  })
  const followUp = await post('@Scout And the tests?')
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  turn('answer', asked.id, true)
  await flush()
  await eventually(() => expect(settled).toHaveLength(1))
  await post('@Scout And the docs?')
  await eventually(() => expect(recoveries).toHaveLength(1))
  await Promise.all(recoveries)
  // The follow-up may still join this turn, which would make the answer its own.
  expect(asked.read()).not.toHaveProperty('handedOff')

  turn('follow-up', followUp.id)
  await flush()
  await Promise.all(settled)
  expect(settled).toHaveLength(1)
  expect(asked.read()).toMatchObject({ reply: ANSWER, outcome: 'success', handedOff: ['sage'] })
  expect(latest()).toBe(ANSWER)
})

it('settles a waiting answer once, below a newer post, when the follow-up opens no turn', async () => {
  const { rig, store, asked, post, turn, flush, settled, unread } = await answering()
  await post('@Scout And the tests?')
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  turn('answer', asked.id, true)
  await flush()
  await eventually(() => expect(unread).toEqual(['answer']))
  await post('Thanks, both.')
  expect(asked.read()).not.toHaveProperty('handedOff')
  await rig.settleRejected(rig.dispatch.mock.calls[1]![0].clientMessageId, 'Refused.')
  await flush()
  await Promise.all(settled)
  expect(asked.read()).toMatchObject({ reply: ANSWER, outcome: 'success', handedOff: ['sage'] })
  const askedOfSage = store
    .messages('release')
    .filter(({ turns }) => turns.some((t) => t.botId === 'sage'))
  expect(askedOfSage).toHaveLength(1)
  // The refused follow-up is news of its own.
  expect(unread.filter((turnId) => turnId === 'answer')).toHaveLength(1)
  expect(store.listing()[0]!.latest?.text).toBe(ANSWER)
})
