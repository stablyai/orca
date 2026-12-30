// Automations on Telegram group messages: a missed guard here starts runs in a loop, twice, on a
// request, or on a group its owner isn't in.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationEventTrigger, AutomationRunEvent } from '#shared/automation-event-triggers'
import { BotSchema } from '#shared/bot-types'
import { botResultPlaces } from '../bots/runs/bot-result-place'
import type { EventStartGate } from '../automations/automation-trigger-runs'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { installLocalThreadMute } from '../local-connectors/admission'
import { registerLocalChatActions } from '../local-connectors/chat-actions'
import { withLocalTriggerRefs } from '../local-connectors/message-trigger-refs'
import type { LocalMessageTriggers } from '../local-connectors/message-triggers'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import type { TelegramMessage } from './telegram-api-types'
import { telegramChatActions } from './telegram-actions'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'

const NOW = 1_800_000_000_000
const TOKEN = ['800101', `TEST_ONLY_scout_${'x'.repeat(22)}`].join(':')
const GROUP = -1005001
const ADA = { id: 7001, is_bot: false, first_name: 'Ada' }
const LIN = { id: 7002, is_bot: false, first_name: 'Lin' }

type Rule = Extract<AutomationEventTrigger, { source: 'telegram' }>
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function setUp(
  rule: Partial<Rule> = {},
  options: {
    ownerThere?: boolean
    starts?: boolean
    onRun?: (event: AutomationRunEvent) => void
  } = {}
) {
  const linked = new Set<string>()
  const listeners: Parameters<ExternalConversationSeam['watch']>[1][] = []
  const sent: string[] = []
  const dir = await mkdtemp(join(tmpdir(), 'orca-tg-triggers-'))
  const fake = new FakeTelegramServer()
  await fake.start()
  fake.registerBot(TOKEN, {
    id: 800101,
    is_bot: true,
    first_name: 'Scout',
    username: 'scout_bot',
    can_join_groups: true,
    can_read_all_group_messages: true,
    supports_inline_queries: false
  })
  const members = options.ownerThere === false ? [LIN.id] : [ADA.id, LIN.id]
  fake.setGroup(TOKEN, GROUP, 'Help Desk', members)
  const bot = BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    telegramBots: [{ telegramBotId: '800101', botUsername: 'scout_bot' }],
    createdAt: NOW,
    updatedAt: NOW
  })
  const ran: AutomationRunEvent[] = []
  const automations: ReturnType<LocalMessageTriggers['automations']> = [
    {
      id: 'triage',
      enabled: true,
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'thread' },
      on: [{ id: 'on-1', source: 'telegram', event: 'message', ...rule }]
    }
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a mention or reply goes no further than start or send.
  const seam = {
    watch: (_host: unknown, listener: (typeof listeners)[number]) => {
      listeners.push(listener)
      return () => {}
    },
    receipts: { known: () => false },
    linkedChat: ({ externalId }: { externalId: string }) =>
      linked.has(externalId) ? { sessionId: 's-1', worktreeId: 'ws-scout' } : null,
    start: async (_host: unknown, { externalId }: { externalId: string }) => {
      sent.push(externalId)
      return { initial: { outcome: 'accepted' } }
    },
    send: async (_host: unknown, { externalId }: { externalId: string }) => {
      sent.push(externalId)
      return { outcome: 'accepted' }
    }
  } as unknown as ExternalConversationSeam
  const host = new TelegramHostService({
    userDataPath: dir,
    getBots: () => [bot],
    seam: () => seam,
    host: () => ({}),
    credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
    stateStore: new TelegramStateStore(join(dir, 'state.json')),
    isEnabled: () => true,
    apiBaseUrl: fake.baseUrl,
    now: () => NOW,
    messageTriggers: {
      automations: () => automations,
      run: async (_id, event, gate) => {
        ran.push(event)
        options.onRun?.(event)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this gate reads neither.
        gate?.created({} as Parameters<EventStartGate['created']>[0])
        if (options.starts !== false && event.conversation) {
          linked.add(event.conversation.externalId)
        }
      }
    }
  })
  await host.start()
  await host.attachBot({
    telegramBotId: '800101',
    botToken: TOKEN,
    botUsername: 'scout_bot',
    botName: 'Scout',
    botId: bot.id,
    ownerUserId: String(ADA.id),
    ownerName: 'Ada',
    canReadAllGroupMessages: true,
    updatedAt: '2026-12-09T00:00:00.000Z'
  })
  cleanups.push(async () => {
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush().catch(() => undefined)
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  })
  let id = 100
  const say = (text: string, message: Partial<TelegramMessage> = {}): number => {
    id += 1
    const chat = { id: GROUP, type: 'supergroup' as const, title: 'Help Desk' }
    const sent = { message_id: id, date: NOW / 1000, chat, from: LIN, text, ...message }
    fake.pushUpdate(TOKEN, { message: sent })
    return sent.message_id
  }
  /** Updates are handled in order, so once this one's sender is known the rest are done. */
  const settled = async () => {
    say('/start', {
      from: { id: 7999, is_bot: false, first_name: 'Last' },
      chat: { id: 7999, type: 'private' }
    })
    await vi.waitFor(
      () =>
        expect(host.stateStore.listPeople('800101').some((p) => p.userId === '7999')).toBe(true),
      { timeout: 5_000 }
    )
    return ran
  }
  return { bot, fake, host, listeners, say, settled, sent }
}

describe('Telegram messages that start automations', () => {
  it('starts one run on a new message by anyone, and follows its thread', async () => {
    const { host, say, settled } = await setUp({ in: [`telegram:800101:${GROUP}`] })
    const id = say('login is broken')
    say('login is broken', { message_id: id })
    const externalId = `telegram:800101:${GROUP}:chain:${id}`
    expect(await settled()).toMatchObject([
      {
        triggerId: 'on-1',
        key: `${GROUP}:${id}`,
        messageRef: `telegram:800101:${GROUP}:${id}`,
        text: 'login is broken',
        actor: 'Lin',
        place: 'Help Desk',
        occurredAt: NOW,
        conversation: { source: 'telegram', externalId }
      }
    ])
    expect(host.stateStore.findThreadByReply('800101', GROUP, id)?.conversationId).toBe(externalId)
  })

  it('goes on for a group that Telegram gave a new id', async () => {
    const { host, say, settled } = await setUp({ in: ['telegram:800101:-77'] })
    say('', { chat: { id: GROUP, type: 'supergroup' }, migrate_from_chat_id: -77 })
    say('login is broken')
    expect(await settled()).toMatchObject([{ text: 'login is broken' }])
    expect(host.stateStore.chatIdNow('800101', -77)).toBe(GROUP)
  })

  it('starts none on a mention, a reply, another topic, or anything a person did not write', async () => {
    const { bot, say, settled } = await setUp()
    bot.telegramBots!.push({ telegramBotId: '800102', botUsername: 'pip_bot' })
    const chat = { id: GROUP, type: 'supergroup' as const, title: 'Help Desk', is_forum: true }
    const parent = { message_id: 7, date: 1, chat, from: ADA, text: 'hi' }
    const scout = { id: 800101, is_bot: true, first_name: 'Scout' }
    say('@scout_bot look', { from: ADA })
    // Refused with a notice, then without one.
    say('@scout_bot look')
    say('@scout_bot look')
    // Asked through the bot's other connection, which hears it as a mention.
    say('@pip_bot look')
    say('and this?', { reply_to_message: { ...parent, from: scout } })
    say('me too', { reply_to_message: parent })
    say('in a topic', { chat, is_topic_message: true, message_thread_id: 40 })
    say('done', { from: scout })
    say('done', { from: { id: 9, is_bot: true, first_name: 'Pip' } })
    say('@scout_bot done', { from: { id: 9, is_bot: true, first_name: 'Pip' } })
    say('Scout done', {
      from: { id: 9, is_bot: true, first_name: 'Pip' },
      entities: [{ type: 'text_mention', offset: 0, length: 5, user: scout }]
    })
    say('news', { sender_chat: { id: -9, type: 'channel', title: 'News' } })
    say('hello', { chat: { id: LIN.id, type: 'private' } })
    say('', { text: undefined })
    expect(await settled()).toEqual([])
  })

  it.each([
    ['reaches its chat', true],
    ['asks nobody once the run fails to start', false]
  ])('a reply without a mention %s', async (_, starts) => {
    const { say, settled, sent } = await setUp({}, { starts })
    const id = say('login is broken')
    const chat = { id: GROUP, type: 'supergroup' as const }
    const parent = { message_id: id, date: 1, chat, from: LIN, text: 'login is broken' }
    say('and the logs?', { from: ADA, reply_to_message: parent })
    expect(await settled()).toHaveLength(1)
    expect(sent).toEqual(starts ? [`telegram:800101:${GROUP}:chain:${id}`] : [])
  })

  it('starts none where its owner is not in the group', async () => {
    const { say, settled } = await setUp({}, { ownerThere: false })
    say('anyone there?')
    expect(await settled()).toEqual([])
  })

  it.each([true, false])(
    'lists a group for results only where its owner is (%s)',
    async (ownerThere) => {
      const { bot, fake, host, say, settled } = await setUp({}, { ownerThere })
      const registered = registerLocalChatActions(telegramChatActions)
      cleanups.push(async () => registered())
      say('hi')
      await settled()
      fake.setGroup(TOKEN, GROUP, 'Help Desk', [800101, LIN.id, ...(ownerThere ? [ADA.id] : [])])
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host is read.
      const runtime = { parts: { bots: { telegramHost: host } } } as unknown as Parameters<
        typeof botResultPlaces
      >[0]
      const ref = `telegram:800101:${GROUP}`
      const list = () => botResultPlaces(runtime, null, bot, { saved: ref })
      const place = { ref, app: 'telegram', name: 'Help Desk', workspace: undefined }
      expect(await list()).toEqual({
        places: ownerThere ? [place] : [],
        failed: [],
        more: [],
        // A post there would still go out, so it is not gone.
        ...(ownerThere ? { saved: { name: 'Help Desk' } } : {})
      })
      // Another connection that isn't ready may have more, and may have the saved one.
      bot.telegramBots!.push({ telegramBotId: '800102', botUsername: 'pip_bot' })
      const part = await botResultPlaces(runtime, null, bot, { saved: 'telegram:800102:-5' })
      expect(part).toMatchObject({ places: ownerThere ? [{ ref }] : [], failed: ['telegram'] })
      expect(part).not.toHaveProperty('saved')
      bot.telegramBots!.pop()
      expect(
        (await botResultPlaces(runtime, null, bot, { saved: 'telegram:800102:-5' })).saved
      ).toEqual({ gone: true })
      // No answer is no "no".
      vi.spyOn(host.getClient('800101')!, 'getChat').mockRejectedValue(new Error('no answer'))
      expect(await list()).toEqual({ places: [], failed: ['telegram'], more: [] })
    }
  )

  it.each([
    ['drops the message at a lasting refusal', 400, 'Bad Request: member list is inaccessible', 0],
    ['asks again when Telegram gives no answer', 503, 'Service Unavailable', 1]
  ])('%s', async (_, status, description, runs) => {
    const { fake, say, settled } = await setUp()
    fake.injectNextError(TOKEN, 'getChatMember', { status, errorCode: status, description })
    say('anyone there?')
    expect(await settled()).toHaveLength(runs)
    const asked = fake.recordedCalls.filter(({ method }) => method === 'getChatMember')
    expect(asked).toHaveLength(runs + 1)
  })

  it('keeps a chain its chat, and left, when its topic number comes or goes', async () => {
    const { host, say, settled, sent } = await setUp({ subject: `telegram:800101:${GROUP}:40:40` })
    const chat = { id: GROUP, type: 'supergroup' as const, is_forum: true }
    const inTopic = { chat, is_topic_message: true, message_thread_id: 40 }
    const replyTo = (id: number) => ({
      from: ADA,
      reply_to_message: { message_id: id, date: 1, chat, from: LIN }
    })
    const old = `telegram:800101:${GROUP}:chain:50`
    await host.stateStore.bindThread('800101', {
      conversationId: old,
      botId: 'bot-scout',
      chatId: GROUP,
      kind: 'chain',
      rootMessageId: 50,
      messageIds: [50],
      updatedAt: NOW
    })
    const root = say('first', inTopic)
    say('topics are off', replyTo(root))
    say('topics are on', { ...inTopic, ...replyTo(50) })
    await settled()
    const chain = `telegram:800101:${GROUP}:chain:${root}:40`
    expect(sent).toEqual([chain, old])
    installLocalThreadMute('telegram', { isMuted: (id) => id === chain, unmute: async () => {} })
    cleanups.push(async () => installLocalThreadMute('telegram', null))
    say('still there?', replyTo(root))
    say('and here?', replyTo(50))
    await vi.waitFor(() => expect(sent).toEqual([chain, old, old]))
  })

  it('tells the run of a file, with its command only from someone who may ask', async () => {
    const { say, settled } = await setUp()
    const photo = [{ file_id: 'f-1', file_unique_id: 'AQAD', width: 9, height: 9 }]
    const id = say('', { text: undefined, photo, from: ADA })
    say('', { text: undefined, caption: 'x'.repeat(4096), photo })
    const [owners, others] = (await settled()).map(({ text = '' }) => text)
    expect(owners).toContain(`orca telegram read telegram:800101:${GROUP}:${id} --download AQAD`)
    expect(others).toMatch(/^x+\n\n\[image: photo-\d+\.jpg, image\/jpeg\]$/)
    expect(others).toHaveLength(4096)
  })

  it('starts on every new message of a named topic, and follows only replies to one', async () => {
    const ask = (externalId: string, promptId = 'p-1') =>
      listeners.forEach((listener) =>
        listener({
          kind: 'prompt',
          conversation: { source: 'telegram', externalId },
          worktreeId: 'ws-scout',
          paneKey: 'pane-1',
          prompt: {
            kind: 'approval',
            promptId,
            tool: 'bash',
            summary: 'ls',
            raisedBy: 'conversation',
            options: [{ id: 'allow', label: 'Approve' }]
          }
        })
      )
    const { fake, host, listeners, say, settled, sent } = await setUp(
      { subject: `telegram:800101:${GROUP}:40:40` },
      { onRun: ({ conversation }) => ask(conversation!.externalId) }
    )
    const chat = { id: GROUP, type: 'supergroup' as const, title: 'Help Desk', is_forum: true }
    const inTopic = (topic: number) => ({
      chat,
      is_topic_message: true,
      message_thread_id: topic,
      reply_to_message: { message_id: topic, date: 1, chat, from: ADA }
    })
    say('general', { chat })
    say('elsewhere', inTopic(41))
    const first = say('first', inTopic(40))
    // The owner may ask the bot, yet a new message there is no reply to its answer.
    say('second', { ...inTopic(40), from: ADA })
    const parent = { message_id: first, date: 1, chat, from: LIN, text: 'first' }
    say('and the logs?', { ...inTopic(40), from: ADA, reply_to_message: parent })
    expect((await settled()).map(({ text }) => text)).toEqual(['first', 'second'])
    const externalId = `telegram:800101:${GROUP}:chain:${first}:40`
    expect(sent).toEqual([externalId])
    // A question is no reply, so only its topic keeps it out of General: both asked before their
    // thread was saved, and one asked once it is gone.
    await host.stateStore.purgeBot('800101')
    ask(externalId, 'p-2')
    const asked = () =>
      fake.recordedCalls.filter(
        ({ method, body }) => method === 'sendMessage' && String(body.text).includes('bash')
      )
    await vi.waitFor(() => expect(asked()).toHaveLength(3))
    expect(asked().map(({ body }) => body.message_thread_id)).toEqual([40, 40, 40])
  })
})

it('saves names and links as refs, and no rule that could never start', async () => {
  const { bot, fake, host, say, settled } = await setUp()
  cleanups.push(async () => registered())
  const registered = registerLocalChatActions(telegramChatActions)
  say('hi')
  await settled()
  const save = async (rule: Partial<Rule>) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host is read.
    const runtime = {
      parts: {
        bots: {
          telegramHost: host
        }
      }
    } as unknown as Parameters<typeof withLocalTriggerRefs>[0]
    const on = { id: 'on-new', source: 'telegram', event: 'message', ...rule } as const
    return (await withLocalTriggerRefs(runtime, bot, [on]))[0]
  }
  const place = `telegram:800101:${GROUP}`
  expect(await save({ in: ['help desk'], from: ['Lin'] })).toMatchObject({
    in: [place],
    from: ['7002'],
    names: { [place]: 'Help Desk', 7002: 'Lin' }
  })
  const link = 'https://t.me/c/5001/'
  for (const subject of [`${link}40/55`, `${link}40/55?single`, `${link}55?thread=40`]) {
    expect(await save({ subject })).toMatchObject({ subject: `${place}:40:40` })
  }
  for (const subject of [`${link}0/55`, `${link}1/55`, 'https://t.me/helpdesk/40/55']) {
    await expect(save({ subject })).rejects.toThrow('takes one topic')
  }
  await expect(save({ subject: `${place}:55` })).rejects.toThrow('takes one topic')
  await expect(save({ in: ['Nowhere'] })).rejects.toThrow('No Telegram group')
  const busy = { status: 503, errorCode: 503, description: 'Service Unavailable' }
  fake.injectNextError(TOKEN, 'getChat', busy)
  await expect(save({ in: ['help desk'] })).rejects.toThrow("didn't answer")
  await expect(save({ in: ['telegram:999:-1'] })).rejects.toThrow('Name a group')
  expect(await save({ in: ['telegram:800101:workspace'], subject: `${place}:40:40` })).toBeTruthy()
  bot.telegramBots!.push({ telegramBotId: '800102', botUsername: 'pip_bot' })
  await expect(save({})).rejects.toThrow('several Telegram connections')
})
