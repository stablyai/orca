// Automations on group messages: a missed guard here starts runs in a loop, twice, or on a group its
// owner isn't in.
import { join } from 'node:path'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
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
  setAgentSessionAttachmentStore(null)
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

  it('delivers opted-in attachments and cards and keeps forwarded authors in context', async () => {
    const g = await setUp([automation('triage')], {
      messagesById: {
        om_bundle: [
          { message_id: 'om_bundle', msg_type: 'merge_forward' },
          {
            message_id: 'om_child',
            chat_id: 'oc_topic_grp',
            msg_type: 'text',
            sender: { id: 'ou_owner_ada', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'inside only' }) },
            upper_message_id: 'om_bundle'
          }
        ]
      }
    })
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(join(g.dir, 'files'), { hasSession: () => true })
    )
    g.bots[0]!.larkApps![0]!.groupDefaults = { allText: true }
    const send = async (id: string, type: string, body: object) => {
      await g.say(
        '',
        { message_id: id, message_type: type, content: JSON.stringify(body) },
        { id: 'ou_member_sam' }
      )
    }
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, ...Array(32).fill(3)])
    for (const id of ['om_image', 'om_post']) {
      g.server.addResource(id, 'img_1', { bytes: png, contentType: 'image/png' })
    }
    await send('om_emoji', 'text', { text: '👍' })
    await send('om_image', 'image', { image_key: 'img_1' })
    await send('om_post', 'post', { content: [[{ tag: 'img', image_key: 'img_1' }]] })
    for (const [type, name, contentType] of [
      ['file', 'guide.pdf', 'application/pdf'],
      ['audio', 'note.opus', 'audio/ogg'],
      ['media', 'clip.mp4', 'video/mp4']
    ] as const) {
      const id = `om_${type}`
      g.server.addResource(id, 'file_1', { bytes: Buffer.from('fixture'), contentType })
      await send(id, type, { file_key: 'file_1', file_name: name })
    }
    await send('om_card', 'interactive', {
      title: 'Review design',
      elements: [[{ tag: 'text', text: 'new design' }]]
    })
    await send('om_bundle', 'merge_forward', { text: 'Merged and Forwarded Message' })
    expect(await g.settled()).toEqual([])
    expect(g.fake.turns).toHaveLength(8)
    const byId = new Map(g.fake.turns.map((turn) => [turn.deliveryId, turn]))
    for (const [id, file] of Object.entries({
      om_image: 'image.png',
      om_post: 'image.png',
      om_file: 'guide.pdf',
      om_audio: 'note.opus',
      om_media: 'clip.mp4'
    })) {
      expect(byId.get(id)?.prompt).toContain(file)
    }
    expect(byId.get('om_emoji')?.prompt).toBe('👍')
    expect(byId.get('om_card')?.prompt).toContain('new design')
    expect(byId.get('om_bundle')?.asker).toMatchObject({
      userId: 'ou_member_sam',
      role: 'member',
      context: [{ kind: 'forwarded', text: expect.stringContaining('inside only') }]
    })
  })

  it('uses the native chat once for eligible text and leaves other messages to automations', async () => {
    const { say, settled, bots, fake } = await setUp([automation('triage')])
    bots[0]!.larkApps![0]!.groupDefaults = { allText: true }
    const id = await say('status', {}, { id: 'ou_owner_ada' })
    await say('status', { message_id: id }, { id: 'ou_owner_ada' })
    await say('feedback')
    expect((await settled()).map((run) => run.event.text)).toEqual(['feedback'])
    expect(fake.turns.map((turn) => turn.deliveryId)).toEqual([id])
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
