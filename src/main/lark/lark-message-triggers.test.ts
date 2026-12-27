// Automations on group messages: a missed guard here starts runs in a loop, twice, or on a group its
// owner isn't in.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationEventTrigger, AutomationRunEvent } from '#shared/automation-event-triggers'
import type { EventStartGate } from '../automations/automation-trigger-runs'
import { connectorTriggers } from '../connector-cloud/connector-triggers'
import { installLocalThreadMute } from '../local-connectors/admission'
import {
  matchesHeardMessage,
  type LocalMessageTriggers
} from '../local-connectors/message-triggers'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../runtime/client/desktop-renderer-runtime-capabilities'
import { automationForClient } from '../runtime/rpc/automation-rules-for-client'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { clearLarkChatMembers } from './lark-chat-members'
import { larkTriggerRef } from './lark-message-triggers'

const GROUP = `lark:${APP_SCOUT}:oc_topic_grp`
const person = (openId: string, app = APP_SCOUT) => `lark:${app}:user:${openId}`
const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
afterEach(async () => {
  await cleanupTopicHarness(tracker)
  clearLarkChatMembers()
})

type Rule = Extract<AutomationEventTrigger, { source: 'lark' }>
type Ran = { automationId: string; event: AutomationRunEvent }

const automation = (
  id: string,
  rule: Partial<Rule> = {},
  resultsTo: 'thread' | 'chat' = 'thread'
): ReturnType<LocalMessageTriggers['automations']>[number] => ({
  id,
  enabled: true,
  bot: { botId: 'bot-scout', runsIn: 'new', resultsTo },
  on: [{ id: `on-${id}`, source: 'lark', event: 'message', ...rule }]
})

async function setUp(
  automations: ReturnType<typeof automation>[],
  options: Parameters<typeof createTopicHarness>[1] = {},
  launch: () => Promise<boolean> = async () => true
) {
  const ran: Ran[] = []
  const harness = await createTopicHarness(tracker, {
    ...options,
    messageTriggers: {
      automations: () => automations,
      run: async (automationId, event, gate?: EventStartGate) => {
        ran.push({ automationId, event })
        // As the runner does: what the gate opens is there before the run starts.
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this gate reads neither.
        gate?.created({} as Parameters<EventStartGate['created']>[0])
        if ((await launch()) && event.conversation) {
          harness.fake.linked.add(event.conversation.externalId)
        }
      }
    }
  })
  const handling = vi.spyOn(harness.service.router, 'handleMessage')
  let sent = 0
  const say = async (
    text: string,
    message: Record<string, unknown> = {},
    sender: { id?: string; type?: string } = {}
  ): Promise<string> => {
    sent += 1
    const id = `om_msg_${sent}`
    await harness.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: {
        sender_id: { open_id: sender.id ?? 'ou_teammate_lin' },
        sender_type: sender.type ?? 'user'
      },
      message: {
        message_id: id,
        chat_id: 'oc_topic_grp',
        chat_type: 'group',
        create_time: '1800000000000',
        message_type: 'text',
        content: JSON.stringify({ text }),
        ...message
      }
    })
    return id
  }
  /** Every message before a last one, which always starts a run, is handled. */
  const settled = async () => {
    const last = await say('last one')
    await vi.waitFor(() =>
      expect(ran.some(({ event }) => event.messageRef?.endsWith(last))).toBe(true)
    )
    await Promise.all(handling.mock.results.map(({ value }) => value))
    return ran.filter(({ event }) => !event.messageRef?.endsWith(last))
  }
  return { ...harness, ran, say, settled }
}

const BOT_TAG = [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]

describe('Feishu/Lark messages that start automations', () => {
  it('starts one run on a new message by anyone, though they may not ask the bot', async () => {
    const { say, settled } = await setUp([automation('triage', { in: [GROUP] })])
    const id = await say('login is broken')
    await say('login is broken', { message_id: id })
    const runs = await settled()
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      automationId: 'triage',
      event: {
        triggerId: 'on-triage',
        key: `oc_topic_grp:${id}`,
        messageRef: `${GROUP}::${id}`,
        text: 'login is broken',
        actor: 'Lin',
        place: 'Release Room',
        occurredAt: 1800000000000,
        conversation: { source: 'lark', externalId: `${APP_SCOUT}:${id}` }
      }
    })
  })

  it('starts none on a mention, a reply, a direct message or anything a bot wrote', async () => {
    const { say, settled, fake } = await setUp([automation('triage')])
    await say('@_user_1 look', { mentions: BOT_TAG }, { id: 'ou_owner_ada' })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    // Refused with a notice, then without one.
    await say('@_user_1 look', { mentions: BOT_TAG })
    await say('@_user_1 look', { mentions: BOT_TAG })
    await say('me too', { root_id: 'om_other', parent_id: 'om_other' })
    await say('hello', { chat_type: 'p2p', chat_id: 'oc_dm' })
    await say('done', {}, { id: 'ou_bot_scout', type: 'app' })
    await say('done', {}, { id: 'ou_bot_pip', type: 'app' })
    await say('done', {}, { id: 'ou_bot_scout' })
    expect(await settled()).toEqual([])
  })

  it('starts none while the bot is paused or off, or where its owner is not in the group', async () => {
    const off = { ...automation('off'), enabled: false }
    const paused = await setUp([automation('triage')])
    paused.bots[0]!.paused = true
    await paused.say('anyone there?')
    await paused.say('@_user_1 hi', { mentions: BOT_TAG }, { id: 'ou_owner_ada' })
    await vi.waitFor(() => expect(JSON.stringify(paused.server.ops)).toContain('paused'))
    expect(paused.ran).toEqual([])

    clearLarkChatMembers()
    const alone = await setUp([off, automation('triage')], {
      scout: {
        chats: [
          {
            chatId: 'oc_topic_grp',
            name: 'Release Room',
            members: [{ openId: 'ou_teammate_lin', name: 'Lin' }]
          }
        ]
      }
    })
    await alone.say('anyone there?')
    // The owner's own message shows the owner is there, so it alone starts one.
    await alone.say('me', {}, { id: 'ou_owner_ada' })
    await vi.waitFor(() => expect(alone.ran).toHaveLength(1))
    expect(alone.ran[0]).toMatchObject({ automationId: 'triage', event: { text: 'me' } })
  })

  it('starts none on a message recalled before it came, or in a thread the bot left', async () => {
    const sentAt = String(Date.now() - 2 * 3_600_000)
    const { say, settled, stateStore } = await setUp(
      [automation('triage'), automation('thread', { subject: `${GROUP}:om_root` })],
      { messagesById: { om_gone: [{ message_id: 'om_gone', deleted: true }] } }
    )
    await say('oops', { message_id: 'om_gone', create_time: sentAt })
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'om_root',
      rootMessageId: 'om_root',
      chatId: 'oc_topic_grp',
      botId: 'bot-scout'
    })
    installLocalThreadMute('lark', { isMuted: () => true, unmute: async () => {} })
    await say('hm', { root_id: 'om_root', parent_id: 'om_root' })
    const runs = await settled()
    installLocalThreadMute('lark', null)
    expect(runs).toEqual([])
  })

  it.each([
    ['joins its chat', true, 1],
    ['asks nobody once the run fails to start', false, 0]
  ])('a reply while the run starts %s', async (_, starts, turns) => {
    const launched = Promise.withResolvers<boolean>()
    const { say, settled, fake } = await setUp([automation('triage')], {}, () => launched.promise)
    const id = await say('login is broken')
    const reply = { root_id: id, parent_id: id, thread_id: 'omt_new' }
    await say('and the logs?', reply, { id: 'ou_owner_ada' })
    launched.resolve(starts)
    expect(await settled()).toHaveLength(1)
    expect(fake.turns).toHaveLength(turns)
  })

  it("keeps to a rule's group, words, people and thread", async () => {
    const { say, settled } = await setUp([
      automation('words', { textContains: 'Deploy' }),
      automation('elsewhere', { in: [`lark:${APP_SCOUT}:oc_other`] }),
      automation('from-sam', { from: [person('ou_member_sam')] }),
      automation('not-lin', { exceptFrom: [person('ou_teammate_lin')] }),
      automation('thread', { subject: `${GROUP}:om_root` }),
      automation('any')
    ])
    await say('the DEPLOY failed')
    await say('hm', { root_id: 'om_root', parent_id: 'om_root', thread_id: 'omt_1' })
    await say('hi', {}, { id: 'ou_member_sam' })
    const runs = (await settled()).map(
      ({ automationId, event }) => `${automationId}: ${event.text}`
    )
    expect(runs.sort()).toEqual([
      'any: hi',
      'any: the DEPLOY failed',
      'from-sam: hi',
      'not-lin: hi',
      'thread: hm',
      'words: the DEPLOY failed'
    ])
  })

  it('answers in the thread, where a reply without a mention reaches the same chat', async () => {
    const { say, settled, server, outbox, service, fake } = await setUp([automation('triage')])
    const id = await say('login is broken')
    const [run] = await settled()
    const conversation = run!.event.conversation!
    await outbox.journal.enqueueFilled!({
      account: `lark:${APP_SCOUT}`,
      deliveryId: 'report:1',
      conversation,
      sessionId: 's-1',
      prose: 'Filed it.',
      filledAt: 1
    })
    service.repliesFilled()
    await vi.waitFor(() =>
      expect(server.ops).toContainEqual(
        expect.objectContaining({
          kind: 'reply',
          targetId: id,
          replyInThread: true,
          content: expect.stringContaining('Filed it.')
        })
      )
    )
    await say(
      'thanks, and the logs?',
      { root_id: id, parent_id: id, thread_id: 'omt_new' },
      { id: 'ou_owner_ada' }
    )
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    expect(fake.turns[0]).toMatchObject({ externalId: conversation.externalId })
  })
})

it("keeps people as one app's, and takes no thread for one", async () => {
  const { service, bots } = await setUp([])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host is read.
  const runtime = { larkHost: service } as unknown as Parameters<typeof larkTriggerRef>[0]
  const find = (written: string) => larkTriggerRef(runtime, bots[0]!, 'person', written)
  expect((await find('ou_teammate_lin')).value).toBe(person('ou_teammate_lin'))
  await expect(find(`${GROUP}:omt_1`)).rejects.toThrow('take people')
  const lin = { source: 'lark', isReply: false, threadRefs: [], placeRefs: [], text: 'hi' } as const
  const exceptFrom = [person('ou_teammate_lin')]
  const rule: Rule = { id: 'on-a', source: 'lark', event: 'message', exceptFrom }
  const heardIn = (app: string) =>
    matchesHeardMessage(rule, {
      ...lin,
      authorId: 'ou_x',
      key: '',
      threadRef: '',
      messageRef: '',
      externalId: '',
      occurredAt: 1,
      authorRef: person('ou_x', app),
      peopleRefs: person('', app)
    })
  expect([heardIn(APP_SCOUT), heardIn('cli_other')]).toEqual([true, false])
})

describe('where these rules are read', () => {
  const saved = automation('triage')
  it('never goes to Orca Cloud, nor to a client from before it', () => {
    expect(connectorTriggers([{ ...saved, missedRunGraceMinutes: 60 }])).toEqual([])
    expect(automationForClient(saved, { clientCapabilities: [] }).on).toEqual([])
    expect(automationForClient(saved, { clientCapabilities: undefined }).on).toHaveLength(1)
    const clientCapabilities = DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
    expect(automationForClient(saved, { clientCapabilities }).on).toHaveLength(1)
  })
})
