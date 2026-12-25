import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { handleTelegramRead } from './telegram-action-read-download'
import type { TelegramMessage } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '800303'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const OWNER = { id: 5001, is_bot: false, first_name: 'Maya' }
const STRANGER = { id: 6006, is_bot: false, first_name: 'Nora' }
const DM = { id: 5001, type: 'private' as const }
const GROUP = { id: -700, type: 'group' as const, title: 'Garden' }
const FORUM = { id: -100500, type: 'supergroup' as const, is_forum: true, title: 'Design' }
const IN_TOPIC = { chat: FORUM, is_topic_message: true, message_thread_id: 77 }
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

describe('telegram albums', () => {
  const scout = makeTestBot({
    id: 'bot-scout',
    name: 'Scout',
    telegramBots: [{ telegramBotId: BOT_ID, botUsername: 'scout_bot' }]
  })
  let dir: string
  let fake: FakeTelegramServer
  let hosts: TelegramHostService[]
  let delivered: { id: string; externalId: string; prompt: string; context: string[] }[]
  let failStarts: number
  let nextUpdateId: number
  const getUpdates = vi.spyOn(TelegramBotApiClient.prototype, 'getUpdates')

  const seamStub = {
    receipts: { known: () => false },
    watch: () => () => {},
    linkedChat: (key: { externalId: string }) =>
      delivered.some((d) => d.externalId === key.externalId)
        ? { sessionId: 's-1', worktreeId: 'w-1' }
        : null,
    start: async (
      _h: unknown,
      key: { externalId: string },
      id: string,
      input: { prompt: string; asker?: { context?: readonly { text: string }[] } }
    ) => {
      if (failStarts > 0) {
        failStarts -= 1
        throw new Error('transient host hiccup')
      }
      const context = (input.asker?.context ?? []).map((item) => item.text)
      delivered.push({ id, externalId: key.externalId, prompt: input.prompt, context })
      return { initial: { outcome: 'accepted' } }
    },
    send: async (_h: unknown, key: { externalId: string }, id: string, input: { text: string }) => {
      delivered.push({ id, externalId: key.externalId, prompt: input.text, context: [] })
      return { outcome: 'accepted' }
    }
  }

  async function startHost(): Promise<TelegramHostService> {
    const host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [scout],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls the members stubbed above.
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host: () => ({}),
      credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      apiBaseUrl: fake.baseUrl,
      now: () => 1_700_000_000_000,
      isEnabled: () => true
    })
    hosts.push(host)
    await host.start()
    return host
  }

  async function stopHost(host: TelegramHostService): Promise<void> {
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush()
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-tg-albums-'))
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(join(dir, AGENT_SESSION_ATTACHMENTS_DIR_NAME), {
        hasSession: () => true
      })
    )
    fake = new FakeTelegramServer()
    hosts = []
    delivered = []
    failStarts = 0
    nextUpdateId = 10
    getUpdates.mockClear()
    await fake.start()
    fake.registerBot(TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_bot'
    })
    const host = await startHost()
    await host.attachBot({
      telegramBotId: BOT_ID,
      botToken: TOKEN,
      botUsername: 'scout_bot',
      botName: 'Scout',
      botId: 'bot-scout',
      ownerUserId: '5001',
      ownerName: 'Maya',
      canReadAllGroupMessages: true,
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
  })

  afterEach(async () => {
    await Promise.all(hosts.map(stopHost))
    setAgentSessionAttachmentStore(null)
    await fake.close()
    rmSync(dir, { recursive: true, force: true })
  })

  // Update IDs follow the order sent, so message_id = update_id + 100.
  function send(message: Partial<TelegramMessage>): number {
    const messageId = nextUpdateId + 100
    fake.pushUpdate(TOKEN, {
      update_id: nextUpdateId++,
      message: {
        message_id: messageId,
        date: 1_700_000_000,
        chat: GROUP,
        from: OWNER,
        ...message
      }
    })
    return messageId
  }

  function sendItem(album: string, message: Partial<TelegramMessage> = {}, size = 9): number {
    const id = `${album}_${nextUpdateId}`
    fake.addDownloadableFile(TOKEN, id, `photos/${id}.png`, Uint8Array.from([...PNG, 1]))
    return send({
      media_group_id: album,
      photo: [{ file_id: id, file_unique_id: id, width: 10, height: 10, file_size: size }],
      ...message
    })
  }

  const filesIn = (prompt: string) =>
    [...prompt.matchAll(/: photo-(\d+)/g)].map((m) => Number(m[1]))
  const calls = (method: string) =>
    fake.recordedCalls.filter((c) => c.method === method).map((c) => c.body)
  const notices = () =>
    calls('sendMessage').flatMap((c) => (c.text === 'Working on it…' ? [] : [c.text]))
  const deliveries = (count: number) =>
    vi.waitFor(() => expect(delivered).toHaveLength(count), { timeout: 5_000 })
  const polled = (messageId: number) =>
    vi.waitFor(() =>
      expect(getUpdates.mock.settledResults).toContainEqual({
        type: 'fulfilled',
        value: expect.arrayContaining([
          expect.objectContaining({ message: expect.objectContaining({ message_id: messageId }) })
        ])
      })
    )
  const allHandled = (host = hosts[0]!) =>
    vi.waitFor(() => expect(host.stateStore.getOffset(BOT_ID)).toBe(nextUpdateId), {
      timeout: 5_000
    })

  it.each<[string, Partial<TelegramMessage>, string]>([
    ['a direct message', { chat: DM }, `telegram:${BOT_ID}:5001:dm`],
    ['a group', {}, `telegram:${BOT_ID}:-700:chain:110`],
    ['a topic', IN_TOPIC, `telegram:${BOT_ID}:-100500:topic:77`]
  ])(
    'asks once with every file when an album in %s arrives over two polls',
    async (_place, place, externalId) => {
      const first = sendItem('a', place)
      await polled(first)
      const second = sendItem('a', { ...place, caption: '@scout_bot which one is ripe?' })
      const third = sendItem('a', place)
      await deliveries(1)
      await allHandled()
      expect(delivered).toHaveLength(1)
      expect(delivered[0]).toMatchObject({ externalId, context: [] })
      expect(delivered[0]!.prompt).toContain('which one is ripe?')
      expect(filesIn(delivered[0]!.prompt)).toEqual([first, second, third])
      expect(calls('setMessageReaction').map((c) => c.message_id)).toEqual([first])
    }
  )

  it('takes an album sent as a reply, and a reply to any of its items, into the same conversation', async () => {
    const root = send({ text: '@scout_bot hello' })
    await deliveries(1)
    const reply_to_message = { message_id: root, date: 1_700_000_000, chat: GROUP, from: OWNER }
    const first = sendItem('a', { reply_to_message, caption: 'and these?' })
    const second = sendItem('a')
    await deliveries(2)
    send({
      text: 'the last one',
      reply_to_message: { message_id: second, date: 1_700_000_000, chat: GROUP, from: OWNER }
    })
    await deliveries(3)
    expect(filesIn(delivered[1]!.prompt)).toEqual([first, second])
    expect(new Set(delivered.map((d) => d.externalId)).size).toBe(1)
  })

  it('shows an earlier album as one entry, and turns away people who may not ask once, with no file commands', async () => {
    const first = sendItem('a', { caption: 'three pots' })
    const second = sendItem('a')
    sendItem('b', { from: STRANGER, caption: '@scout_bot my pots' })
    sendItem('b', { from: STRANGER })
    send({ text: '@scout_bot what is on the second picture?' })
    await deliveries(1)
    const line = (id: number) =>
      `[image a_${id - 100}: photo-${id}.jpg, image/jpeg; \`orca telegram read telegram:${BOT_ID}:-700:${first} --download a_${id - 100}\` saves it]`
    expect(delivered[0]!.context).toEqual([
      `three pots\n\n${line(first)}\n${line(second)}`,
      '@scout_bot my pots\n\n[image: photo-112.jpg, image/jpeg]\n[image: photo-113.jpg, image/jpeg]'
    ])
    const turnedAway = calls('sendMessage').filter((c) =>
      String(c.text).startsWith('Only the owner')
    )
    expect(turnedAway).toHaveLength(1)
    expect(calls('getFile')).toEqual([])
  })

  it('keeps two albums and the text after them in order, without holding up another chat', async () => {
    const a1 = sendItem('a', { caption: '@scout_bot first' })
    const b1 = sendItem('b', { caption: '@scout_bot second' })
    const a2 = sendItem('a')
    const b2 = sendItem('b')
    send({ text: '@scout_bot third' })
    send({ chat: DM, text: 'unrelated' })
    await deliveries(1)
    expect(delivered[0]!.prompt).toContain('unrelated')
    await deliveries(4)
    expect(delivered.slice(1).map((d) => filesIn(d.prompt))).toEqual([[a1, a2], [b1, b2], []])
    expect(delivered[3]!.prompt).toContain('third')
    await allHandled()
    expect(delivered).toHaveLength(4)
  })

  it('handles a tapped button while an album is still arriving', async () => {
    const onCallback = vi.spyOn(hosts[0]!.bridge, 'handleCallback')
    sendItem('a', { chat: DM })
    fake.pushUpdate(TOKEN, {
      update_id: nextUpdateId++,
      callback_query: {
        id: 'q1',
        from: OWNER,
        data: 's:token',
        message: { message_id: 1, date: 1_700_000_000, chat: DM }
      }
    })
    await vi.waitFor(() => expect(onCallback).toHaveBeenCalledTimes(1))
    expect(delivered).toEqual([])
    await deliveries(1)
    await allHandled()
    expect(onCallback).toHaveBeenCalledTimes(1)
  })

  it('loses nothing and answers nothing twice when Orca quits while an album is arriving', async () => {
    const first = sendItem('a', { chat: DM, caption: 'compare' })
    const second = sendItem('a', { chat: DM })
    send({ text: '@scout_bot elsewhere' })
    await deliveries(1)
    await stopHost(hosts[0]!)
    expect(delivered).toHaveLength(1)
    expect(hosts[0]!.stateStore.getOffset(BOT_ID)).toBeLessThanOrEqual(10)

    const rerun = await startHost()
    await deliveries(2)
    expect(filesIn(delivered[1]!.prompt)).toEqual([first, second])
    await allHandled(rerun)
    await stopHost(rerun)
    const last = await startHost()
    send({ chat: DM, text: 'after the restart' })
    await allHandled(last)
    expect(delivered).toHaveLength(3)
  })

  it('waits for the rest again when an album goes on after it was answered', async () => {
    const first = sendItem('a', { chat: DM })
    await deliveries(1)
    const late = [sendItem('a', { chat: DM })]
    await polled(late[0]!)
    late.push(sendItem('a', { chat: DM }))
    await deliveries(2)
    expect(delivered.map((d) => filesIn(d.prompt))).toEqual([[first], late])
  })

  it('keeps a late item of an answered album while another album is still open', async () => {
    const b1 = sendItem('b', { caption: '@scout_bot compare' })
    const a1 = sendItem('a', { chat: DM })
    await polled(a1)
    const b2 = sendItem('b')
    await deliveries(1)
    const a2 = sendItem('a', { chat: DM })
    await deliveries(3)
    expect(delivered.map((d) => filesIn(d.prompt))).toEqual([[a1], [b1, b2], [a2]])
  })

  it('hands over a late item of an answered album once when Orca restarts before it arrives', async () => {
    const b1 = sendItem('b', { caption: '@scout_bot compare' })
    const a1 = sendItem('a', { chat: DM })
    await polled(a1)
    const b2 = sendItem('b')
    await deliveries(1)
    await stopHost(hosts[0]!)
    // The other album still arriving makes Telegram send the answered item again.
    expect(hosts[0]!.stateStore.getOffset(BOT_ID)).toBeLessThanOrEqual(10)

    const late = [sendItem('a', { chat: DM, caption: 'and these' }), sendItem('a', { chat: DM })]
    const rerun = await startHost()
    await allHandled(rerun)
    expect(delivered.map((d) => filesIn(d.prompt))).toEqual([[a1], [b1, b2], late])
    expect(delivered[2]!.prompt).toContain('and these')
  })

  it('leaves out every photo that v1.4.322 answered when a late one arrives after the upgrade', async () => {
    await stopHost(hosts[0]!)
    const album = [1, 2, 3].map(() => sendItem('a', { chat: DM, caption: 'answered' }))
    expect(album).toEqual([110, 111, 112])
    // v1.4.322 saved each hand-over's last update and first photo: here 110 with 111, then 112.
    const at = 1_700_000_000_000
    const seenMessages = { 'u:11': at, 'm:5001:110': at, 'u:12': at, 'm:5001:112': at }
    const state = { version: 1, bots: { [BOT_ID]: { updateOffset: 10, seenMessages } } }
    writeFileSync(join(dir, 'state.json'), JSON.stringify(state))

    const late = sendItem('a', { chat: DM, caption: 'and this' })
    await allHandled(await startHost())
    expect(delivered.map((d) => filesIn(d.prompt))).toEqual([[late]])
    expect(delivered[0]!.prompt).toContain('and this')
    expect(delivered[0]!.prompt).not.toContain('answered')
  })

  it('hands over a whole album after a restart when Orca quit while downloading it', async () => {
    const getFile = vi.spyOn(hosts[0]!.getClient(BOT_ID)!, 'getFile').mockImplementationOnce(
      (_id, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('stopped')))
        })
    )
    const album = [sendItem('a', { chat: DM }), sendItem('a', { chat: DM })]
    await vi.waitFor(() => expect(getFile).toHaveBeenCalled(), { timeout: 5_000 })
    await stopHost(hosts[0]!)
    expect(delivered).toEqual([])

    await allHandled(await startHost())
    expect(delivered.map((d) => filesIn(d.prompt))).toEqual([album])
  })

  it('retries a whole album after a failed start', async () => {
    failStarts = 1
    const first = sendItem('a', { chat: DM })
    const second = sendItem('a', { chat: DM })
    await deliveries(1)
    expect(filesIn(delivered[0]!.prompt)).toEqual([first, second])
  })

  it.each<[string, Partial<TelegramMessage>, string]>([
    ['a direct message', { chat: DM }, '5001'],
    ['a group', { caption: '@scout_bot sort these' }, '-700'],
    ['a topic', { ...IN_TOPIC, caption: '@scout_bot sort these' }, '-100500:77']
  ])(
    'attaches four of seven files in %s and lists the rest, ready to download',
    async (_place, place, chat) => {
      const ids = [sendItem('a', place)]
      ids.push(...[1, 2, 3, 4, 5, 6].map(() => sendItem('a', { ...place, caption: undefined })))
      await deliveries(1)
      const { prompt } = delivered[0]!
      const ref = `telegram:${BOT_ID}:${chat}:${ids[0]}`
      expect(prompt.match(/saved at/g)).toHaveLength(4)
      expect(prompt.split('\n').slice(-3)).toEqual(
        ids
          .slice(4)
          .map(
            (id) =>
              `[image a_${id - 100}: photo-${id}.jpg, image/jpeg; \`orca telegram read ${ref} --download a_${id - 100}\` saves it]`
          )
      )
      expect(notices()).toEqual([])
      const context = {
        bot: scout,
        runtime: {},
        wakingTarget: null,
        signal: new AbortController().signal
      }
      const last = `a_${ids[6]! - 100}`
      expect(await handleTelegramRead(hosts[0]!, ref, { download: last }, context)).toMatchObject({
        ok: true,
        result: { download: { id: last, name: `photo-${ids[6]}.png` } }
      })
    }
  )

  it('reports a file over the size limit, attached or listed, and nothing about the count', async () => {
    const big = 25 * 1024 * 1024
    const ids = [sendItem('a', { chat: DM }), sendItem('a', { chat: DM }, big)]
    ids.push(...[1, 2, 3].map(() => sendItem('a', { chat: DM })), sendItem('a', { chat: DM }, big))
    await deliveries(1)
    const { prompt } = delivered[0]!
    expect(prompt).toContain(`photo-${ids[1]}.jpg (image/jpeg, 26214400 bytes), not attached`)
    expect(prompt).toContain(`photo-${ids[5]}.jpg (image/jpeg, 26214400 bytes), not attached`)
    expect(prompt.match(/--download \w+/g)).toEqual([`--download a_${ids[4]! - 100}`])
    expect(notices()).toEqual([
      'Skipped photo-111.jpg (over the 20 MB limit).\nSkipped photo-115.jpg (over the 20 MB limit).'
    ])
  })
})
