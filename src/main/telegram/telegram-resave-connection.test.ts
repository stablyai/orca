// Saving a live bot's own token again replaces its API client; work already running must not be lost.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramCredentialStore, type TelegramBotCredential } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'
import { connectTelegramWithToken } from './telegram-token-connect'

const BOT_ID = '800404'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'b'.repeat(20)}`].join(':')
const NOW = 1_700_000_000_000
const OWNER = { id: 5001, is_bot: false, first_name: 'Maya' }

function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

describe('saving a live Telegram bot again', () => {
  let dir: string
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let bots: Bot[]
  let owed: JournalConnectorReplyRow[]
  let prompts: string[]
  let onRead: () => Promise<void>
  let onFetch: (method: string) => Promise<void>

  const readOwed = async (_account: string, after: string | null) => {
    const page = owed.filter((r) => after === null || r.deliveryId > after)
    await onRead()
    return page
  }
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    fillOutcomes: async () => false,
    readOwed,
    sent: async (keys) => {
      owed = owed.filter((r) => !keys.some((k) => k.deliveryId === r.deliveryId))
    }
  }
  const save = (overHost: Parameters<typeof connectTelegramWithToken>[0]['host'] = host) =>
    connectTelegramWithToken({
      host: overHost,
      bot: bots[0]!,
      updateBot: async (id, edit) => {
        bots = bots.map((b) => (b.id === id ? { ...b, ...edit(b) } : b))
      },
      token: TOKEN,
      apiBaseUrl: fake.baseUrl
    })
  const texts = () =>
    fake.recordedCalls.filter((c) => c.method === 'sendMessage').map((c) => c.body.text)

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-resave-'))
    fake = new FakeTelegramServer()
    await fake.start()
    fake.registerBot(TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_bot',
      can_join_groups: true,
      can_read_all_group_messages: false
    })
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(join(dir, AGENT_SESSION_ATTACHMENTS_DIR_NAME), {
        hasSession: () => true
      })
    )
    bots = [
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        telegramBots: [
          { telegramBotId: BOT_ID, botUsername: 'scout_bot', ownerTelegramUserId: '5001' }
        ]
      })
    ]
    owed = []
    prompts = []
    onRead = async () => {}
    onFetch = async () => {}
    const seam = {
      receipts: { known: () => false },
      watch: () => () => {},
      linkedChat: () => null,
      start: async (_h: unknown, _key: unknown, _id: string, input: { prompt: string }) => {
        prompts.push(input.prompt)
        return { initial: { outcome: 'accepted' } }
      }
    }
    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => bots,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls the members stubbed above.
      seam: () => seam as unknown as ExternalConversationSeam,
      host: () => ({}),
      replyJournal: () => journal,
      credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      apiBaseUrl: fake.baseUrl,
      fetchFn: async (input, init) => {
        const res = await fetch(input, init)
        await onFetch(String(input).split('/').pop()!)
        return res
      },
      now: () => NOW,
      isEnabled: () => true
    })
  })

  afterEach(async () => {
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush()
    setAgentSessionAttachmentStore(null)
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  })

  async function startConnected(): Promise<void> {
    await host.credentialStore.saveBot({
      telegramBotId: BOT_ID,
      botToken: TOKEN,
      botUsername: 'scout_bot',
      botId: 'bot-scout',
      ownerUserId: '5001'
    })
    await host.start()
  }

  it('sends a waiting reply once when the save lands while the outbox is being read', async () => {
    const reading = gate()
    const release = gate()
    onRead = async () => {
      reading.open()
      await release.opened
    }
    owed.push({
      account: `telegram:${BOT_ID}`,
      deliveryId: 'd-1',
      conversation: { source: 'telegram', externalId: `telegram:${BOT_ID}:5001:dm` },
      sessionId: 's-1',
      epoch: 'e-1',
      messageId: 'm-1',
      queued: false,
      fill: {
        answerDeliveryId: 'a-1',
        outcome: 'answered',
        prose: 'The figs are ripe',
        filledAt: NOW
      }
    })
    await startConnected()
    await reading.opened
    const before = host.getClient(BOT_ID)
    expect(await save()).toMatchObject({ ok: true, value: { status: 'claimed' } })
    expect(host.getClient(BOT_ID)).not.toBe(before)
    release.open()
    await vi.waitFor(() => expect(owed).toEqual([]), { timeout: 3_000 })
    expect(texts()).toEqual(['The figs are ripe'])
  })

  it('still hands over a photo whose download was running when the bot was saved again', async () => {
    const downloading = gate()
    const release = gate()
    onFetch = async (method) => {
      if (method === 'getFile') {
        downloading.open()
        await release.opened
      }
    }
    await startConnected()
    fake.addDownloadableFile(TOKEN, 'fig', 'photos/fig.png', Uint8Array.from([0x89, 0x50, 0x4e]))
    fake.pushUpdate(TOKEN, {
      update_id: 10,
      message: {
        message_id: 110,
        date: NOW / 1000,
        chat: { id: 5001, type: 'private' },
        from: OWNER,
        caption: 'is this ripe?',
        photo: [{ file_id: 'fig', file_unique_id: 'fig', width: 1, height: 1, file_size: 3 }]
      }
    })
    await downloading.opened
    expect(await save()).toMatchObject({ ok: true })
    release.open()
    await vi.waitFor(() => expect(host.stateStore.getOffset(BOT_ID)).toBe(11), { timeout: 3_000 })
    expect(prompts).toEqual([expect.stringContaining('is this ripe?')])
  })

  it('records group privacy as off when a save recovers unreadable credentials', async () => {
    const release = gate()
    let held = false
    onFetch = async (method) => {
      if (method === 'setMySettings' && !held) {
        held = true
        await release.opened
      }
    }
    const recovered = await save(async (cred: TelegramBotCredential) => {
      await host.credentialStore.overwriteWithBot(cred)
      await host.start()
      return host
    })
    expect(recovered).toMatchObject({ ok: true, value: { status: 'claimed' } })
    release.open()
    await vi.waitFor(() => expect(host.getCredential(BOT_ID)?.canReadAllGroupMessages).toBe(true), {
      timeout: 3_000
    })
    expect(bots[0]!.telegramBots?.[0]?.ownerTelegramUserId).toBe('5001')
  })
})
