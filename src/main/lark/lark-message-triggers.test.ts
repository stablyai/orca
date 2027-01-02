// Automations on group messages: a missed guard here starts runs in a loop, twice, or on a group its
// owner isn't in.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationEventTrigger, AutomationRunEvent } from '#shared/automation-event-triggers'
import type { EventStartGate } from '../automations/automation-trigger-runs'
import { connectorTriggers } from '../connector-cloud/connector-triggers'
import { withLocalTriggerRefs } from '../local-connectors/message-trigger-refs'
import type { LocalMessageTriggers } from '../local-connectors/message-triggers'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../runtime/client/desktop-renderer-runtime-capabilities'
import { automationForClient } from '../runtime/rpc/automation-rules-for-client'
import {
  APP_PIP,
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
    const { say, settled, fake, bots } = await setUp([automation('triage')])
    bots[0]!.larkApps!.push({ appId: APP_PIP, region: 'lark', botName: 'Pip' })
    await say('@_user_1 look', { mentions: BOT_TAG }, { id: 'ou_owner_ada' })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    // Refused with a notice, then without one.
    await say('@_user_1 look', { mentions: BOT_TAG })
    await say('@_user_1 look', { mentions: BOT_TAG })
    // Asked through the bot's other app, which hears it as a mention.
    const otherTag = [{ key: '@_user_1', id: { open_id: 'ou_pip_as_scout_sees' }, name: 'Pip' }]
    await say('@_user_1 look', { mentions: otherTag })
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

  it('starts none on a message recalled before it came', async () => {
    const { say, settled } = await setUp([automation('triage')], {
      messagesById: { om_gone: [{ message_id: 'om_gone', deleted: true }] }
    })
    await say('oops', { message_id: 'om_gone', create_time: '1700000000000' })
    expect(await settled()).toEqual([])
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

  it("keeps to a rule's group, words and people", async () => {
    const { say, settled } = await setUp([
      automation('words', { textContains: 'Deploy' }),
      automation('elsewhere', { in: [`lark:${APP_SCOUT}:oc_other`] }),
      automation('from-sam', { from: [person('ou_member_sam')] }),
      automation('not-lin', { exceptFrom: [person('ou_teammate_lin')] }),
      automation('not-lin-in-pip', { exceptFrom: [person('ou_lin_pip', APP_PIP)] }),
      automation('any')
    ])
    await say('the DEPLOY failed')
    await say('hi', {}, { id: 'ou_member_sam' })
    const runs = (await settled()).map(
      ({ automationId, event }) => `${automationId}: ${event.text}`
    )
    expect(runs.sort()).toEqual([
      'any: hi',
      'any: the DEPLOY failed',
      'from-sam: hi',
      'not-lin: hi',
      'words: the DEPLOY failed'
    ])
  })

  it('keeps answering a topic whose first message arrives after its replies', async () => {
    // The first is still being handled when the others arrive.
    const { say, push, fake } = await setUp([])
    const inTopic = { rootId: 'om_root', threadId: 'omt_t', text: '@_user_1 look' }
    await push(APP_SCOUT, { ...inTopic, id: 'om_first' })
    await push(APP_SCOUT, { ...inTopic, id: 'om_reply' })
    await say('late', { message_id: 'om_root', thread_id: 'omt_t' })
    await push(APP_SCOUT, { ...inTopic, id: 'om_later' })
    await vi.waitFor(
      () =>
        expect(fake.turns.map((turn) => turn.deliveryId)).toEqual([
          'om_first',
          'om_reply',
          'om_later'
        ]),
      5_000
    )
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

it('saves no rule that could never start: one on replies, or on people of another app', async () => {
  const { service, bots } = await setUp([])
  const bot = bots[0]!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host is read.
  const runtime = {
    parts: {
      bots: {
        larkHost: service
      }
    }
  } as unknown as Parameters<typeof larkTriggerRef>[0]
  await expect(larkTriggerRef(runtime, bot, 'person', `${GROUP}:omt_1`)).rejects.toThrow(
    'take people'
  )
  const save = (rule: Partial<Rule>) => {
    const { on } = automation('triage', rule)
    return withLocalTriggerRefs(runtime, bot, on!, on)
  }
  await expect(save({ subject: `${GROUP}:omt_1` })).rejects.toThrow("subject= doesn't work")
  const lin = person('ou_teammate_lin')
  const linInPip = person('ou_lin_pip', APP_PIP)
  await expect(save({ in: [GROUP], exceptFrom: [linInPip] })).rejects.toThrow('several')
  await expect(save({ exceptFrom: [lin, linInPip] })).rejects.toThrow('several')
  expect(await save({ exceptFrom: [lin] })).toMatchObject([{ exceptFrom: [lin] }])
  bot.larkApps!.push({ appId: APP_PIP, region: 'lark' })
  await expect(save({ exceptFrom: [lin] })).rejects.toThrow('name its group')
  expect(await save({ in: [GROUP], from: [lin] })).toMatchObject([{ in: [GROUP], from: [lin] }])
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

describe('coexistence with Feishu/Lark group regex triggers', () => {
  const regexRule = (pattern: string, enabled = true) => [
    { appId: APP_SCOUT, chatId: 'oc_topic_grp', enabled, pattern }
  ]
  const sentinel = () => automation('sentinel', { textContains: 'last one' })

  it('hands off to eligible lark.message automations when regex skips a topic group or 3 transient lookup failures without waking directly or posting a notice', async () => {
    // 1) Topic group: regex refuses directly & stays silent; eligible lark.message still runs once (deduped).
    const topic = await setUp(
      [automation('triage', { in: [GROUP], textContains: 'deploy' }), sentinel()],
      {
        scout: {
          chats: [
            {
              chatId: 'oc_topic_grp',
              name: 'Release Room',
              chatMode: 'topic',
              groupMessageType: 'thread',
              members: [
                { openId: 'ou_owner_ada', name: 'Ada' },
                { openId: 'ou_teammate_lin', name: 'Lin' }
              ]
            }
          ]
        }
      }
    )
    topic.bots[0]!.larkGroupRegexTriggers = regexRule('^deploy')
    const topicOpsBefore = topic.server.ops.length
    const dupId = await topic.say('deploy failed', {}, { id: 'ou_owner_ada' })
    await topic.say('deploy failed', { message_id: dupId }, { id: 'ou_owner_ada' })
    const topicRuns = await topic.settled()
    expect(topic.fake.turns).toHaveLength(0)
    expect(topic.server.ops.slice(topicOpsBefore).filter((op) => op.kind === 'reply')).toEqual([])
    expect(topicRuns).toHaveLength(1)
    expect(topicRuns[0]?.automationId).toBe('triage')

    // 2) Transient 503 x3 on chat-mode lookup: direct stays silent (0), eligible lark.message still runs (1).
    clearLarkChatMembers()
    const flaky = await setUp([
      automation('triage', { in: [GROUP], textContains: 'deploy' }),
      sentinel()
    ])
    flaky.bots[0]!.larkGroupRegexTriggers = regexRule('^deploy')
    const client = flaky.service.getRestClient(APP_SCOUT)!
    const origGet = client.authedGet.bind(client)
    vi.spyOn(client, 'authedGet').mockImplementation(async (path: string) => {
      if (path === '/open-apis/im/v1/chats/oc_topic_grp') {
        throw Object.assign(new Error('HTTP 503'), { status: 503 })
      }
      return origGet(path)
    })
    Reflect.set(Object(Reflect.get(flaky.service.router, 'deps')), 'chatModeRetryDelaysMs', [1, 1])
    const flakyOpsBefore = flaky.server.ops.length
    await flaky.say('deploy failed', {}, { id: 'ou_owner_ada' })
    const flakyRuns = await flaky.settled()
    expect(flaky.fake.turns).toHaveLength(0)
    expect(flaky.server.ops.slice(flakyOpsBefore).filter((op) => op.kind === 'reply')).toEqual([])
    expect(flakyRuns).toHaveLength(1)
    expect(flakyRuns[0]?.automationId).toBe('triage')
  })

  it('enforces baseline paused, recalled, owner-in-group, and sender filters when regex fallback hands off to lark.message', async () => {
    // 1) Bot paused mid-retry: fallback MUST see live paused=true and run 0 automations.
    const paused = await setUp([automation('triage', { in: [GROUP], textContains: 'deploy' })])
    paused.bots[0]!.larkGroupRegexTriggers = regexRule('^deploy')
    const client = paused.service.getRestClient(APP_SCOUT)!
    const origGet = client.authedGet.bind(client)
    let firstLookup = true
    vi.spyOn(client, 'authedGet').mockImplementation(async (path: string) => {
      if (path === '/open-apis/im/v1/chats/oc_topic_grp') {
        if (firstLookup) {
          firstLookup = false
          paused.bots[0]!.paused = true
        }
        throw Object.assign(new Error('HTTP 503'), { status: 503 })
      }
      return origGet(path)
    })
    Reflect.set(Object(Reflect.get(paused.service.router, 'deps')), 'chatModeRetryDelaysMs', [1, 1])
    const handling = vi.spyOn(paused.service.router, 'handleMessage')
    await paused.say('deploy while pausing', {}, { id: 'ou_owner_ada' })
    await vi.waitFor(() => expect(handling).toHaveBeenCalledTimes(1))
    await Promise.all(handling.mock.results.map(({ value }) => value))
    expect(paused.fake.turns).toHaveLength(0)
    expect(paused.ran).toEqual([])

    // 2) Owner not in group on topic fallback: 0 direct, 0 automation (matches no-regex baseline).
    clearLarkChatMembers()
    const noOwner = await setUp([automation('triage', { in: [GROUP], textContains: 'deploy' })], {
      scout: {
        chats: [
          {
            chatId: 'oc_topic_grp',
            name: 'Release Room',
            chatMode: 'topic',
            groupMessageType: 'thread',
            members: [{ openId: 'ou_member_sam', name: 'Sam' }]
          }
        ]
      }
    })
    noOwner.bots[0]!.members = [
      {
        id: 'oc_topic_grp',
        name: 'Release Room',
        source: 'lark',
        workspaceId: APP_SCOUT,
        kind: 'group'
      }
    ]
    noOwner.bots[0]!.larkGroupRegexTriggers = regexRule('^deploy')
    const noOwnerHandling = vi.spyOn(noOwner.service.router, 'handleMessage')
    await noOwner.say('deploy without owner', {}, { id: 'ou_member_sam' })
    await vi.waitFor(() => expect(noOwnerHandling).toHaveBeenCalledTimes(1))
    await Promise.all(noOwnerHandling.mock.results.map(({ value }) => value))
    expect(noOwner.fake.turns).toHaveLength(0)
    expect(noOwner.ran).toEqual([])

    // 3) Late recall, from=/exceptFrom=, bot/self senders on topic fallback: only eligible Sam message runs.
    clearLarkChatMembers()
    const gated = await setUp(
      [
        automation('sam-only', {
          in: [GROUP],
          from: [person('ou_member_sam')],
          exceptFrom: [person('ou_owner_ada')],
          textContains: 'deploy'
        }),
        sentinel()
      ],
      {
        scout: {
          chats: [
            {
              chatId: 'oc_topic_grp',
              name: 'Release Room',
              chatMode: 'topic',
              groupMessageType: 'thread',
              members: [
                { openId: 'ou_owner_ada', name: 'Ada' },
                { openId: 'ou_member_sam', name: 'Sam' }
              ]
            }
          ]
        },
        messagesById: { om_recalled_rx: [{ message_id: 'om_recalled_rx', deleted: true }] }
      }
    )
    gated.bots[0]!.larkGroupRegexTriggers = regexRule('^deploy')
    await gated.say(
      'deploy recalled',
      { message_id: 'om_recalled_rx', create_time: '1700000000000' },
      { id: 'ou_member_sam' }
    )
    await gated.say('deploy from bot', {}, { id: 'ou_other_bot', type: 'app' })
    await gated.say('deploy from self', {}, { id: 'ou_bot_scout' })
    await gated.say('deploy from ada', {}, { id: 'ou_owner_ada' })
    await gated.say('deploy from sam', {}, { id: 'ou_member_sam' })
    const gatedRuns = await gated.settled()
    expect(gated.fake.turns).toHaveLength(0)
    expect(gatedRuns).toHaveLength(1)
    expect(gatedRuns[0]?.event.text).toBe('deploy from sam')
  })
})
