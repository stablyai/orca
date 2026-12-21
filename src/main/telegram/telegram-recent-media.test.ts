// Integration tests for earlier Telegram media placeholders and `orca telegram read --download`
// through real TelegramHostService, FakeTelegramServer, connector.act, and attachment store.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_ATTACHMENTS_DIR_NAME,
  isCommittedAgentSessionAttachmentPath
} from '../../shared/agent-session/agent-session-attachments'
import { BotSchema, type Bot } from '../../shared/bot-types'
import {
  connectorAskerPrompt,
  connectorMessageShownText
} from '../../shared/connector-asker-prompt'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { registerLocalChatActions } from '../local-connectors/chat-actions'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { CONNECTOR_ACT_METHOD } from '../runtime/rpc/methods/connector-act'
import { createOrchestrationRpcHarness } from '../runtime/rpc/methods/orchestration/rpc-test-harness'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { telegramChatActions } from './telegram-actions'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'

const SCOUT = '777001'
const SCOUT_TOKEN = `${SCOUT}:TEST_ONLY_scout_${'a'.repeat(20)}`
const OWNER = 5001
const SAM = 6001
const OUTSIDER = 7001
const GROUP = -500900
const MIGRATED_GROUP = -100500900
const FORUM_GROUP = -100888001
const BOT_CHAT = '55555555-5555-4555-8555-555555555555'
const BOT_HOME = folderWorkspaceKey('ws-scout')
const NOW_MS = 1_700_000_000_000
const NOW_SEC = Math.floor(NOW_MS / 1000)

// Realistic Telegram file_id length (>64 chars) paired with compact file_unique_id (<=64 chars).
const LONG_FILE_ID = `AgACAgIAAx0C_${'A'.repeat(78)}`
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0,
  1, 8, 6, 0, 0, 0, 31, 21, 196, 137
])

describe('Telegram earlier media placeholders and read --download', () => {
  const harness = createOrchestrationRpcHarness()
  let dir: string
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let dispatcher: RpcDispatcher
  let bot: Bot
  let unregisterActions: () => void
  let started: { externalId: string; prompt: string; images: string[]; asker?: ConnectorAsker }[]

  beforeEach(async () => {
    started = []
    unregisterActions = registerLocalChatActions(telegramChatActions)
    dir = mkdtempSync(join(tmpdir(), 'orca-tg-recent-media-'))
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(join(dir, AGENT_SESSION_ATTACHMENTS_DIR_NAME), {
        hasSession: () => true
      })
    )
    fake = new FakeTelegramServer()
    fake.registerBot(SCOUT_TOKEN, {
      id: Number(SCOUT),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_bot',
      can_read_all_group_messages: true
    })
    await fake.start()

    bot = BotSchema.parse({
      id: 'bot-scout',
      name: 'Scout',
      hostId: 'local',
      folder: 'scout',
      folderWorkspaceId: 'ws-scout',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [{ id: String(SAM), name: 'Sam', source: 'telegram', workspaceId: SCOUT }],
      telegramBots: [{ telegramBotId: SCOUT, botUsername: 'scout_bot' }],
      slack: null,
      linear: null,
      github: null,
      createdAt: NOW_MS,
      updatedAt: NOW_MS
    })

    const credentials = new TelegramCredentialStore(join(dir, 'bots.enc'))
    await credentials.saveBot({
      telegramBotId: SCOUT,
      botToken: SCOUT_TOKEN,
      botUsername: 'scout_bot',
      botId: bot.id,
      ownerUserId: String(OWNER),
      ownerName: 'Maya',
      canReadAllGroupMessages: true
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam stub recording start inputs.
    const seamStub = {
      receipts: { known: () => false },
      watch: () => () => {},
      linkedChat: () => null,
      start: async (
        _h: unknown,
        key: { externalId: string },
        _d: string,
        input: { prompt: string; images?: string[]; asker?: ConnectorAsker }
      ) => {
        started.push({
          externalId: key.externalId,
          prompt: input.prompt,
          images: input.images ?? [],
          asker: input.asker
        })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      }
    } as unknown as ExternalConversationSeam

    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => seamStub,
      host: () => ({}),
      replyJournal: () => null,
      credentialStore: credentials,
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl,
      now: () => NOW_MS
    })
    await host.start()

    const { runtime } = harness.setup(false)
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
    vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.bots, 'list').mockImplementation(() => [bot])
    vi.spyOn(runtime, 'getExternalConversationSeam').mockReturnValue(null)
    runtime.telegramHost = host

    const chatRecord = {
      sessionId: BOT_CHAT,
      location: { executionHostId: 'local', workspaceId: BOT_HOME },
      lease: { unreconciled: false, handoffStage: null, claimStatus: 'live', ownerProcess: {} }
    }
    const store = {
      getConversation: (id: string) => (id === BOT_CHAT ? chatRecord : null),
      listConversations: () => [chatRecord],
      requireWritableRecord: (id: string) => (id === BOT_CHAT ? chatRecord : null),
      getVisibleSessionTabIndex: () => null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession reads only getConversation.
    setStructuredAgentSessionHost({ deps: { store } } as never)
    dispatcher = new RpcDispatcher({ runtime, methods: [CONNECTOR_ACT_METHOD] })
  })

  afterEach(async () => {
    unregisterActions()
    setStructuredAgentSessionHost(null)
    setAgentSessionAttachmentStore(null)
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush().catch(() => undefined)
    await fake.close()
    harness.cleanup()
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  const actReadDownload = (ref: string, download: string) =>
    dispatcher.dispatch({
      id: 'r1',
      authToken: 'test',
      method: 'connector.act',
      params: {
        sessionId: BOT_CHAT,
        source: 'telegram',
        verb: 'read',
        ref,
        args: { download, stream: true }
      }
    })

  const getFileCalls = () => fake.recordedCalls.filter((c) => c.method === 'getFile')

  it('shows placeholder lines for earlier photos/albums/clipped captions without auto-downloading, saves via --download, and refuses unauthorized or oversized files', async () => {
    fake.addDownloadableFile(SCOUT_TOKEN, LONG_FILE_ID, 'photos/p100.png', PNG_BYTES)
    fake.addDownloadableFile(SCOUT_TOKEN, 'outsider_fid', 'photos/p101.png', PNG_BYTES)
    fake.addDownloadableFile(SCOUT_TOKEN, 'album2_fid', 'photos/p103.png', PNG_BYTES)
    fake.addDownloadableFile(SCOUT_TOKEN, 'wake_fid', 'photos/p200.png', PNG_BYTES)

    // 1. Captionless photo from owner with >64-char file_id and short file_unique_id.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 100,
        chat: { id: GROUP, type: 'group', title: 'Ops' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: NOW_SEC,
        photo: [
          {
            file_id: LONG_FILE_ID,
            file_unique_id: 'AQAD_owner_100',
            width: 800,
            height: 600,
            file_size: PNG_BYTES.byteLength
          }
        ]
      }
    })
    // 2. Photo from unauthorized person (not on Who can ask).
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 101,
        chat: { id: GROUP, type: 'group', title: 'Ops' },
        from: { id: OUTSIDER, is_bot: false, first_name: 'Nora' },
        date: NOW_SEC + 1,
        caption: 'also see my screenshot',
        photo: [
          {
            file_id: 'outsider_fid',
            file_unique_id: 'AQAD_nora_101',
            width: 400,
            height: 300,
            file_size: PNG_BYTES.byteLength
          }
        ]
      }
    })
    // 3. Album item 1 with a >1000-char caption (must be clipped while keeping placeholder line).
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 102,
        chat: { id: GROUP, type: 'group', title: 'Ops' },
        from: { id: SAM, is_bot: false, first_name: 'Sam' },
        date: NOW_SEC + 2,
        caption: 'C'.repeat(1_200),
        document: {
          file_id: 'big_doc_fid',
          file_unique_id: 'AgAD_big_102',
          file_name: 'trace.zip',
          mime_type: 'application/zip',
          file_size: 25 * 1024 * 1024
        }
      }
    })
    // 4. Album item 2 (captionless photo) from Sam.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 103,
        chat: { id: GROUP, type: 'group', title: 'Ops' },
        from: { id: SAM, is_bot: false, first_name: 'Sam' },
        date: NOW_SEC + 2,
        photo: [
          {
            file_id: 'album2_fid',
            file_unique_id: 'AQAD_sam_103',
            width: 640,
            height: 480,
            file_size: PNG_BYTES.byteLength
          }
        ]
      }
    })
    // 5. Text mention from owner wakes the bot.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 104,
        chat: { id: GROUP, type: 'group', title: 'Ops' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: NOW_SEC + 3,
        text: '@scout_bot inspect these',
        entities: [{ type: 'mention', offset: 0, length: 10 }]
      }
    })

    await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 5_000 })
    // Zero automatic downloads for earlier media.
    expect(getFileCalls()).toEqual([])

    const asker = started[0]!.asker!
    expect(connectorMessageShownText(connectorAskerPrompt('telegram', asker).text)).toBe(
      'inspect these'
    )
    const ownerRef = `telegram:${SCOUT}:${GROUP}:100`
    const docRef = `telegram:${SCOUT}:${GROUP}:102`
    const album2Ref = `telegram:${SCOUT}:${GROUP}:103`
    expect(asker.context).toEqual([
      {
        kind: 'earlier',
        userId: String(OWNER),
        name: 'Maya',
        text: `[image AQAD_owner_100: photo-100.jpg, image/jpeg; \`orca telegram read ${ownerRef} --download AQAD_owner_100\` saves it]`
      },
      {
        kind: 'no_access',
        userId: String(OUTSIDER),
        name: 'Nora',
        text: 'also see my screenshot\n\n[image: photo-101.jpg, image/jpeg]'
      },
      {
        kind: 'earlier',
        userId: String(SAM),
        name: 'Sam',
        text: `${'C'.repeat(999)}…\n\n[file AgAD_big_102: trace.zip, application/zip; \`orca telegram read ${docRef} --download AgAD_big_102\` saves it]`
      },
      {
        kind: 'earlier',
        userId: String(SAM),
        name: 'Sam',
        text: `[image AQAD_sam_103: photo-103.jpg, image/jpeg; \`orca telegram read ${album2Ref} --download AQAD_sam_103\` saves it]`
      }
    ])

    // --download saves the admitted photo via the full >64-char file_id and sniffs PNG magic bytes.
    const dlRes = await actReadDownload(ownerRef, 'AQAD_owner_100')
    expect(dlRes).toMatchObject({
      ok: true,
      result: {
        ok: true,
        result: {
          download: {
            id: 'AQAD_owner_100',
            name: 'photo-100.png',
            type: 'image/png',
            size: PNG_BYTES.byteLength
          }
        }
      }
    })
    const storedPath =
      dlRes.ok &&
      dlRes.result &&
      typeof dlRes.result === 'object' &&
      'result' in dlRes.result &&
      dlRes.result.result &&
      typeof dlRes.result.result === 'object' &&
      'download' in dlRes.result.result &&
      dlRes.result.result.download &&
      typeof dlRes.result.result.download === 'object' &&
      'filePath' in dlRes.result.result.download &&
      typeof dlRes.result.result.download.filePath === 'string'
        ? dlRes.result.result.download.filePath
        : ''
    expect(isCommittedAgentSessionAttachmentPath(storedPath)).toBe(true)
    expect(Buffer.from(readFileSync(storedPath)).equals(PNG_BYTES)).toBe(true)
    expect(getFileCalls()).toHaveLength(1)
    expect(getFileCalls()[0]!.body).toEqual({ file_id: LONG_FILE_ID })

    // Unauthorized sender's file is refused with not_allowed without calling getFile.
    expect(await actReadDownload(`telegram:${SCOUT}:${GROUP}:101`, 'AQAD_nora_101')).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: 'not_allowed',
        message: 'Only files from senders allowed to ask this bot can be downloaded.'
      }
    })
    // Oversized (>20 MB) file is refused clearly without calling getFile.
    expect(await actReadDownload(docRef, 'AgAD_big_102')).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: 'too_large',
        message: 'That Telegram file is over the 20 MB download limit.'
      }
    })
    expect(getFileCalls()).toHaveLength(1)

    // Waking message with its own photo still downloads inline as today.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 200,
        chat: { id: GROUP, type: 'group', title: 'Ops' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: NOW_SEC + 10,
        caption: '@scout_bot check this waking shot',
        photo: [
          {
            file_id: 'wake_fid',
            file_unique_id: 'AQAD_wake_200',
            width: 300,
            height: 200,
            file_size: PNG_BYTES.byteLength
          }
        ]
      }
    })
    await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 5_000 })
    expect(started[1]!.images).toHaveLength(1)
  })

  it('handles edits, forum topics, group-to-supergroup migration, and returns a plain error when forgotten', async () => {
    fake.addDownloadableFile(SCOUT_TOKEN, 'topic_v1', 'photos/t1.png', PNG_BYTES)
    fake.addDownloadableFile(SCOUT_TOKEN, 'topic_v2', 'photos/t2.png', PNG_BYTES)
    fake.addDownloadableFile(SCOUT_TOKEN, 'mig_fid', 'photos/mig.png', PNG_BYTES)

    // Forum topic: photo, then edited_message replacing caption & photo, then mention in topic 77.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 300,
        message_thread_id: 77,
        is_topic_message: true,
        chat: { id: FORUM_GROUP, type: 'supergroup', is_forum: true, title: 'Forum' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: NOW_SEC,
        caption: 'first draft',
        photo: [
          {
            file_id: 'topic_v1',
            file_unique_id: 'AQAD_t1',
            width: 100,
            height: 100,
            file_size: PNG_BYTES.byteLength
          }
        ]
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      edited_message: {
        message_id: 300,
        message_thread_id: 77,
        is_topic_message: true,
        chat: { id: FORUM_GROUP, type: 'supergroup', is_forum: true, title: 'Forum' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: NOW_SEC,
        caption: 'updated caption',
        photo: [
          {
            file_id: 'topic_v2',
            file_unique_id: 'AQAD_t2',
            width: 200,
            height: 200,
            file_size: PNG_BYTES.byteLength
          }
        ]
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 301,
        message_thread_id: 77,
        is_topic_message: true,
        chat: { id: FORUM_GROUP, type: 'supergroup', is_forum: true, title: 'Forum' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: NOW_SEC + 1,
        text: '@scout_bot check topic'
      }
    })
    await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 5_000 })
    const topicRef = `telegram:${SCOUT}:${FORUM_GROUP}:77:300`
    expect(started[0]!.asker?.context).toEqual([
      {
        kind: 'earlier',
        userId: String(OWNER),
        name: 'Maya',
        text: `updated caption\n\n[image AQAD_t2: photo-300.jpg, image/jpeg; \`orca telegram read ${topicRef} --download AQAD_t2\` saves it]`
      }
    ])
    // Old replaced id returns not_found; new id downloads; wrong topic id returns not_found.
    expect(await actReadDownload(topicRef, 'AQAD_t1')).toMatchObject({
      ok: true,
      result: { ok: false, refusal: 'not_found', message: expect.stringContaining('send it again') }
    })
    expect(
      await actReadDownload(`telegram:${SCOUT}:${FORUM_GROUP}:99:300`, 'AQAD_t2')
    ).toMatchObject({
      ok: true,
      result: { ok: false, refusal: 'not_found' }
    })
    expect(await actReadDownload(topicRef, 'AQAD_t2')).toMatchObject({
      ok: true,
      result: { ok: true, result: { download: { id: 'AQAD_t2' } } }
    })

    // Group-to-supergroup migration: photo before migration is downloadable via both new and old refs.
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 400,
        chat: { id: GROUP, type: 'group', title: 'Ops' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: NOW_SEC + 2,
        photo: [
          {
            file_id: 'mig_fid',
            file_unique_id: 'AQAD_mig',
            width: 100,
            height: 100,
            file_size: PNG_BYTES.byteLength
          }
        ]
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 401,
        chat: { id: GROUP, type: 'group' },
        date: NOW_SEC + 3,
        migrate_to_chat_id: MIGRATED_GROUP
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 402,
        chat: { id: MIGRATED_GROUP, type: 'supergroup', title: 'Ops' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: NOW_SEC + 4,
        text: '@scout_bot after migration'
      }
    })
    await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 5_000 })
    const newRef = `telegram:${SCOUT}:${MIGRATED_GROUP}:400`
    const oldRef = `telegram:${SCOUT}:${GROUP}:400`
    expect(started[1]!.asker?.context).toEqual([
      {
        kind: 'earlier',
        userId: String(OWNER),
        name: 'Maya',
        text: `[image AQAD_mig: photo-400.jpg, image/jpeg; \`orca telegram read ${oldRef} --download AQAD_mig\` saves it]`
      }
    ])
    expect(await actReadDownload(newRef, 'AQAD_mig')).toMatchObject({
      ok: true,
      result: { ok: true, result: { download: { id: 'AQAD_mig' } } }
    })
    expect(await actReadDownload(oldRef, 'AQAD_mig')).toMatchObject({
      ok: true,
      result: { ok: true, result: { download: { id: 'AQAD_mig' } } }
    })

    // Post-migration media in the successor chat cannot borrow the old group's Who-can-ask grant.
    bot = {
      ...bot,
      members: [
        ...bot.members,
        {
          id: String(GROUP),
          name: 'Old Ops',
          kind: 'group',
          source: 'telegram',
          workspaceId: SCOUT
        }
      ]
    }
    fake.addDownloadableFile(SCOUT_TOKEN, 'post_mig_fid', 'photos/post.png', PNG_BYTES)
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 400,
        chat: { id: MIGRATED_GROUP, type: 'supergroup', title: 'Ops' },
        from: { id: OUTSIDER, is_bot: false, first_name: 'Nora' },
        date: NOW_SEC + 5,
        photo: [
          {
            file_id: 'post_mig_fid',
            file_unique_id: 'AQAD_post_mig',
            width: 100,
            height: 100,
            file_size: PNG_BYTES.byteLength
          }
        ]
      }
    })
    await vi.waitFor(() =>
      expect(
        host.recentContext.findMessage(SCOUT, MIGRATED_GROUP, undefined, 400)?.message.senderId
      ).toBe(String(OUTSIDER))
    )
    // Old ref still points only to the pre-migration entry (never the post-migration outsider file).
    expect(await actReadDownload(oldRef, 'AQAD_post_mig')).toMatchObject({
      ok: true,
      result: { ok: false, refusal: 'not_found' }
    })
    expect(await actReadDownload(newRef, 'AQAD_post_mig')).toMatchObject({
      ok: true,
      result: { ok: false, refusal: 'not_allowed' }
    })
    expect(await actReadDownload(oldRef, 'AQAD_mig')).toMatchObject({
      ok: true,
      result: { ok: true, result: { download: { id: 'AQAD_mig' } } }
    })

    // Allowed group in a bound forum topic keeps the downloadable ref in buffered teammate context.
    bot = {
      ...bot,
      members: [
        ...bot.members,
        {
          id: String(FORUM_GROUP),
          name: 'Forum',
          kind: 'group',
          source: 'telegram',
          workspaceId: SCOUT
        }
      ]
    }
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 302,
        message_thread_id: 77,
        is_topic_message: true,
        chat: { id: FORUM_GROUP, type: 'supergroup', is_forum: true, title: 'Forum' },
        from: { id: OUTSIDER, is_bot: false, first_name: 'Nora' },
        date: NOW_SEC + 6,
        photo: [
          {
            file_id: 'post_mig_fid',
            file_unique_id: 'AQAD_bound_302',
            width: 100,
            height: 100,
            file_size: PNG_BYTES.byteLength
          }
        ]
      }
    })
    fake.pushUpdate(SCOUT_TOKEN, {
      message: {
        message_id: 303,
        message_thread_id: 77,
        is_topic_message: true,
        chat: { id: FORUM_GROUP, type: 'supergroup', is_forum: true, title: 'Forum' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: NOW_SEC + 7,
        text: 'look at Nora photo'
      }
    })
    await vi.waitFor(() => expect(started).toHaveLength(3), { timeout: 5_000 })
    const boundRef = `telegram:${SCOUT}:${FORUM_GROUP}:77:302`
    expect(started[2]!.asker?.context).toEqual([
      {
        kind: 'no_access',
        userId: String(OUTSIDER),
        name: 'Nora',
        text: `[image AQAD_bound_302: photo-302.jpg, image/jpeg; \`orca telegram read ${boundRef} --download AQAD_bound_302\` saves it]`
      }
    ])
    expect(await actReadDownload(boundRef, 'AQAD_bound_302')).toMatchObject({
      ok: true,
      result: { ok: true, result: { download: { id: 'AQAD_bound_302' } } }
    })

    // Evicting past 20 messages forgets message 400 and returns the plain ask-again error.
    for (let i = 1; i <= 20; i += 1) {
      host.recentContext.push(SCOUT, MIGRATED_GROUP, undefined, {
        messageId: 500 + i,
        senderId: String(OWNER),
        senderName: 'Maya',
        text: `newer ${i}`,
        timestampSec: NOW_SEC + 10 + i
      })
    }
    expect(await actReadDownload(newRef, 'AQAD_mig')).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: 'not_found',
        message:
          'That Telegram file is no longer in memory (Orca restarted or newer messages pushed it out). Ask the sender to send it again.'
      }
    })
  })
})
