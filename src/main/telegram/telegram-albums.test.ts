import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import type { TelegramMessage } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '800303'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const OWNER = { id: 5001, is_bot: false, first_name: 'Maya' }
const DM = { id: 5001, type: 'private' as const }
const GROUP = { id: -700, type: 'group' as const, title: 'Garden' }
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
  const deliveries = (count: number) =>
    vi.waitFor(() => expect(delivered).toHaveLength(count), { timeout: 5_000 })
  const allHandled = (host = hosts[0]!) =>
    vi.waitFor(() => expect(host.stateStore.getOffset(BOT_ID)).toBe(nextUpdateId), {
      timeout: 5_000
    })

  it('delivers an album before text between its photos without holding up another chat', async () => {
    const a1 = sendItem('a', { caption: '@scout_bot first' })
    send({ text: '@scout_bot Which photo is clearer?' })
    const b1 = sendItem('b', { caption: '@scout_bot second' })
    const a2 = sendItem('a')
    const b2 = sendItem('b')
    send({ text: '@scout_bot third' })
    send({ chat: DM, text: 'unrelated' })
    await deliveries(5)
    expect(delivered[0]!.prompt).toContain('unrelated')
    expect(delivered.slice(1).map((d) => filesIn(d.prompt))).toEqual([[a1, a2], [], [b1, b2], []])
    expect(delivered[2]!.prompt).toContain('Which photo is clearer?')
    expect(delivered[4]!.prompt).toContain('third')
    await allHandled()
    expect(delivered).toHaveLength(5)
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

  it('keeps text sent between album photos when Orca quits before handling it', async () => {
    failStarts = 1
    const album = [sendItem('a', { chat: DM })]
    send({ chat: DM, text: 'which is clearer?' })
    album.push(sendItem('a', { chat: DM }))
    const quitting = vi.spyOn(seamStub, 'send').mockRejectedValue(new Error('quitting'))
    await vi.waitFor(() => expect(quitting).toHaveBeenCalled(), { timeout: 5_000 })
    await stopHost(hosts[0]!)
    quitting.mockRestore()
    expect(hosts[0]!.stateStore.getOffset(BOT_ID)).toBe(11)

    await allHandled(await startHost())
    expect(delivered.map((d) => filesIn(d.prompt))).toEqual([album, []])
    expect(delivered[1]!.prompt).toContain('which is clearer?')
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
})
