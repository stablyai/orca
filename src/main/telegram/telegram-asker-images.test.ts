// Telegram files reach the turn through the shared inbound attachment owner and real seam:
// single-write storage, path lines, and structural image-ref blocks on both start and send.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../bots/bot.test-fixture'
import { collectAskerImages } from '../external-conversations/connector-asker-images'
import { connectorTurnImages } from '../external-conversations/connector-turn-images'
import type { ConversationChat } from '../external-conversations/external-conversation-chat'
import type { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { prepareInboundTelegramText } from './telegram-media'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(64).fill(7)])
const PDF = Uint8Array.from(Buffer.from('%PDF-1.7 invented test file'))

describe('Telegram files for the turn', () => {
  const cleanups: (() => unknown)[] = []
  afterEach(async () => {
    setAgentSessionAttachmentStore(null)
    for (const cleanup of cleanups.splice(0)) {
      await cleanup()
    }
  })

  async function setup() {
    const fake = new FakeTelegramServer()
    const apiBaseUrl = await fake.start()
    const dir = mkdtempSync(join(tmpdir(), 'telegram-asker-files-'))
    cleanups.push(
      () => fake.close(),
      () => rmSync(dir, { recursive: true, force: true })
    )
    fake.registerBot(TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_bot'
    })
    const store = new AgentSessionAttachmentStore(dir, { hasSession: () => true })
    const storeSpy = vi.spyOn(store, 'storeFile')
    setAgentSessionAttachmentStore(store)
    const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl })
    const receive = (message: Parameters<typeof prepareInboundTelegramText>[1]) =>
      prepareInboundTelegramText(
        client,
        message,
        { telegramBotId: '800303', chatId: 5001, kind: 'dm' },
        [message.caption],
        async () => true,
        { agent: 'claude' }
      )
    return { fake, dir, client, storeSpy, receive }
  }

  it('delivers saved Telegram photos as image-ref blocks through the real seam on both start and send', async () => {
    const { fake, dir, client, storeSpy } = await setup()
    const stateDir = mkdtempSync(join(tmpdir(), 'telegram-seam-state-'))
    cleanups.push(() => rmSync(stateDir, { recursive: true, force: true }))

    const folderId = 'folder-scout'
    const worktreeId = folderWorkspaceKey(folderId)
    const sessionId = 'session-tg-dm-1'
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout', folderWorkspaceId: folderId })

    let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
      id: folderId,
      externalConversations: []
    }
    const linkStore: ExternalConversationLinkStore = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folderRecord],
      getFolderWorkspace: (id) => (id === folderId ? folderRecord : undefined),
      updateFolderWorkspace: (id, patch) => {
        folderRecord = id === folderId ? { ...folderRecord, ...patch } : folderRecord
      }
    }

    const submittedTurns: AgentJournalMessageItem[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host captures the turn bodies sent through the real seam and sendAgentTurn.
    const chat = {
      deps: {
        store: { getConversation: (id: string) => (id === sessionId ? { currentFence: 0 } : null) }
      },
      conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } }),
      send: async (
        _caller: unknown,
        input: { body?: AgentJournalMessageItem; beforeRun?: () => void }
      ) => {
        input.beforeRun?.()
        if (input.body) {
          submittedTurns.push(input.body)
        }
        return {
          ok: true,
          value: {
            clientMessageId: `msg-${submittedTurns.length}`,
            submission: {
              dispatchState: 'accepted',
              clientMessageId: `msg-${submittedTurns.length}`
            }
          }
        }
      },
      waitForSendSettlement: async () => ({
        dispatchState: 'accepted',
        clientMessageId: `msg-${submittedTurns.length}`
      }),
      subscribeEvents: () => () => {},
      subscribeTurnCompletions: () => () => {},
      subscribeStatus: () => () => {},
      publishedWork: () => ({ actionablePrompts: [] }),
      isTurnRunning: () => false
    } as unknown as ConversationChat

    const host: ExternalConversationHost = {
      chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
      bots: {
        refusal: () => null,
        open: async () => ({
          worktreeId,
          sessionId,
          agent: 'claude',
          bot: { kind: 'bot', botId: bot.id }
        }),
        workLinks: async () => []
      }
    }
    const seam = new ExternalConversationSeam({
      store: linkStore,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: in-memory pass-through receipts stub for unit test.
      receipts: {
        known: () => false,
        run: (_k: unknown, _id: unknown, _m: unknown, _p: unknown, exec: () => Promise<unknown>) =>
          exec()
      } as unknown as DeliveryReceipts,
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      askerImages: connectorTurnImages({ cloud: () => null })
    })
    const startSpy = vi.spyOn(seam, 'start')
    const sendSpy = vi.spyOn(seam, 'send')
    cleanups.push(() => seam.dispose('connectors_disabled'))

    const stateStore = new TelegramStateStore(join(stateDir, 'state.json'))
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => 1_700_000_000_000
    })
    const bridge = new TelegramBridge({
      seam: () => seam,
      host: () => host,
      stateStore,
      getClient: (id) => (id === BOT_ID ? client : null),
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      now: () => 1_700_000_000_000
    })
    cleanups.push(() => bridge.stopWatching())

    const cred = {
      telegramBotId: BOT_ID,
      botToken: TOKEN,
      botUsername: 'scout_bot',
      botName: 'Scout',
      botId: bot.id,
      ownerUserId: '5001',
      updatedAt: '2026-12-09T00:00:00.000Z'
    }
    fake.addDownloadableFile(TOKEN, 'photo-start', 'photos/start.jpg', PNG)
    fake.addDownloadableFile(TOKEN, 'photo-send', 'photos/send.jpg', PNG)

    // 1) First DM photo goes through deliverLocalMessage -> seam.start -> ExternalConversationSeam.deliverToChat.
    const first = await router.routeUpdate(cred, {
      update_id: 1,
      message: {
        message_id: 20,
        date: 1_700_000_000,
        chat: { id: 5001, type: 'private' },
        from: { id: 5001, is_bot: false, first_name: 'Maya' },
        caption: 'first shot',
        photo: [{ file_id: 'photo-start', file_unique_id: 'p20', width: 640, height: 480 }]
      }
    })
    expect(first.kind).toBe('message')
    if (first.kind === 'message') {
      await bridge.dispatchInbound(first)
    }

    // 2) Follow-up DM photo goes through deliverLocalMessage -> seam.send on the linked chat.
    const second = await router.routeUpdate(cred, {
      update_id: 2,
      message: {
        message_id: 21,
        date: 1_700_000_001,
        chat: { id: 5001, type: 'private' },
        from: { id: 5001, is_bot: false, first_name: 'Maya' },
        caption: 'second shot',
        photo: [{ file_id: 'photo-send', file_unique_id: 'p21', width: 640, height: 480 }]
      }
    })
    expect(second.kind).toBe('message')
    if (second.kind === 'message') {
      await bridge.dispatchInbound(second)
    }

    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(sendSpy).toHaveBeenCalledTimes(1)
    expect(submittedTurns).toHaveLength(2)
    const startImages = submittedTurns[0]!.blocks.filter((b) => b.type === 'image-ref')
    const sendImages = submittedTurns[1]!.blocks.filter((b) => b.type === 'image-ref')
    expect(startImages).toHaveLength(1)
    expect(sendImages).toHaveLength(1)
    expect(startImages[0]!.path).toMatch(/photo-20\.png$/)
    expect(sendImages[0]!.path).toMatch(/photo-21\.png$/)
    expect(Uint8Array.from(readFileSync(startImages[0]!.path!))).toEqual(PNG)
    expect(Uint8Array.from(readFileSync(sendImages[0]!.path!))).toEqual(PNG)
    expect(storeSpy).toHaveBeenCalledTimes(2)
    expect(readdirSync(dir)).toHaveLength(2)
  })

  it('saves a PDF and a photo once each, lists their local paths, and hands the photo inline to the turn', async () => {
    const { fake, dir, storeSpy, receive } = await setup()
    fake.addDownloadableFile(TOKEN, 'AgAD-photo_1', 'photos/file_1.jpg', PNG)
    fake.addDownloadableFile(TOKEN, 'BQAD-doc_2', 'documents/file_2.pdf', PDF)
    const { text, images } = await receive({
      message_id: 10,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' },
      caption: 'what is wrong here?',
      photo: [{ file_id: 'AgAD-photo_1', file_unique_id: 'p1', width: 640, height: 480 }],
      document: {
        file_id: 'BQAD-doc_2',
        file_unique_id: 'd2',
        file_name: 'report.pdf',
        mime_type: 'application/pdf'
      }
    })
    expect(images).toHaveLength(1)
    const photoPath = images[0]!
    expect(photoPath.endsWith('photo-10.png')).toBe(true)
    expect(Uint8Array.from(readFileSync(photoPath))).toEqual(PNG)

    const lines = text.split('\n')
    expect(lines.slice(0, 3)).toEqual([
      'what is wrong here?',
      '',
      `[image: photo-10.png (image/png, ${PNG.byteLength} bytes), saved at ${photoPath}]`
    ])
    const pdfMatch = /^\[file: report\.pdf \(application\/pdf, \d+ bytes\), saved at (.+)\]$/.exec(
      lines[3] ?? ''
    )
    expect(pdfMatch).not.toBeNull()
    expect(Uint8Array.from(readFileSync(pdfMatch![1]!))).toEqual(PDF)
    expect(text).not.toContain(TOKEN)
    expect(storeSpy).toHaveBeenCalledTimes(2)
    expect(readdirSync(dir)).toHaveLength(2)
  })

  it('saves an ordinary Telegram video and includes its file path in the request', async () => {
    const { fake, receive } = await setup()
    const bytes = Uint8Array.from([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70])
    fake.addDownloadableFile(TOKEN, 'test-video', 'videos/file_4.mp4', bytes)
    const { text, images } = await receive({
      message_id: 12,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' },
      video: { file_id: 'test-video', file_unique_id: 'v4' }
    })
    const match = /^\[file: video-12\.mp4 \(video\/mp4, 8 bytes\), saved at (.+)\]$/.exec(text)
    expect(match).not.toBeNull()
    expect(Uint8Array.from(readFileSync(match![1]!))).toEqual(bytes)
    expect(images).toEqual([])
  })

  it('passes a video labelled with an image MIME type as a file, not an image', async () => {
    const { fake, receive } = await setup()
    fake.addDownloadableFile(TOKEN, 'test-video-png', 'videos/file_5.mp4', PNG)
    const { text, images } = await receive({
      message_id: 13,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' },
      video: { file_id: 'test-video-png', file_unique_id: 'v5', mime_type: 'image/png' }
    })
    expect(text).toMatch(
      new RegExp(`^\\[file: video-13\\.mp4 \\(video/mp4, ${PNG.length} bytes\\), saved at .+\\]$`)
    )
    expect(images).toEqual([])
  })

  it('keeps a file whose name has a line break on one line, so the turn still gets it', async () => {
    const { fake, receive } = await setup()
    fake.addDownloadableFile(TOKEN, 'BQAD-img_3', 'documents/file_3.png', PNG)
    const { text, images } = await receive({
      message_id: 11,
      date: 1_700_000_000,
      chat: { id: 5001, type: 'private' },
      caption: 'two names',
      document: {
        file_id: 'BQAD-img_3',
        file_unique_id: 'd3',
        file_name: 'two\nlines.png',
        mime_type: 'image/png'
      }
    })
    expect(text.split('\n')).toHaveLength(3)
    expect(images).toHaveLength(1)
  })

  it('starts no download once the turn is already out of time', async () => {
    let started = 0
    const stopped = new AbortController()
    stopped.abort()
    const paths = await collectAskerImages({
      requests: ['a', 'b'],
      fetchOne: async () => {
        started += 1
        throw new Error('network down')
      },
      store: async () => '/never',
      signal: stopped.signal
    })
    expect(paths).toEqual([])
    expect(started).toBe(0)
  })
})
