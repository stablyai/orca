import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_NOW } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import { BotItemsStore } from './bot-items-store'
import { closeFinishedBotChat, QUIET_BOT_CHAT_CLOSE_MS } from './bot-finished-chat-close'
import { closeFinishedBotChatsOnStart, closeQuietBotChats } from './bot-finished-chat-sweeps'
import {
  addDoneItem,
  asRuntime,
  asyncItemsRemote,
  attachChat,
  BG_TASK_CHAT,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  makeBot,
  NO_TASK_CHAT,
  testChatId
} from './bot-finished-chat-close.test-fixture'

describe('bot chat cleanup sweeps', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let itemsStore: BotItemsStore | undefined
  let tmpDir: string | undefined

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    itemsStore?.dispose()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = itemsStore = tmpDir = undefined
  })

  async function setup(sessionId: OrcaSessionId, now?: () => number) {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-chat-sweep-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId,
      location: botLoc(),
      now,
      restartable: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
    )
    await r.host.setSessionTabVisibility(sessionId, true)
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(HOME, true)
    const bot = makeBot(HOME)
    const bg = {
      bots: [bot],
      folders: [{ id: HOME_FOLDER_ID, folderPath: '/tmp/bots/finish-bot' }]
    }
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => bg.bots, assertEnabled: () => {} },
      requireStore: () => ({
        getFolderWorkspaces: () => bg.folders,
        getBots: () => bg.bots,
        getBotsIncludingPending: () => bg.bots
      }),
      chatTabPeople: () => ['owner'],
      chatTabPersonOf: () => 'owner' as const,
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      publishStructuredAgentSessionTab: async ({ sessionId: sid }: { sessionId: string }) => {
        await r.host.setSessionTabVisibility(sid, true)
      },
      focusLaunchedChatInHostWindow: vi.fn(),
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      listAutomations: () => [],
      lookAround: {
        botOfLook: () => null,
        botOfTidyUp: () => null,
        get: () => ({ runs: [], suggestions: [], dismissals: [], tidyUp: { runs: [] } })
      },
      getExternalConversationSeam: () => ({ linkForSession: () => undefined }),
      botItems: {
        itemWrites: new BotItemWriteRevisions(),
        existingStore: async () => asyncItemsRemote(store)
      }
    })
    return { rig: r, db: d, store, bot, runtime, bg }
  }

  const background = (r: QueuedMessageTestRig, id: OrcaSessionId) =>
    r.host.setSessionTabVisibility(id, false, undefined, { background: true })

  const expectTabPlace = (id: OrcaSessionId, place: 'tab' | 'background' | 'closed') =>
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)).toBe(place)

  it('closes quiet chats whose conversations are unloaded and persists them closed', async () => {
    let clock = HOST_TEST_NOW
    const { rig: r, store, bot, runtime } = await setup(NO_TASK_CHAT, () => clock)
    const dailyChat = BG_TASK_CHAT
    const startChat = testChatId(12)
    const taskChat = testChatId(13)
    for (const id of [dailyChat, startChat, taskChat]) {
      expect(await attachChat(r.host, id, `thread-${id}`)).toMatchObject({ ok: true })
      await background(r, id)
    }
    await background(r, NO_TASK_CHAT)
    // The task chat reopened and finished its item recently: not quiet, but finished.
    clock += 60 * 60 * 1000
    await r.host.setSessionTabVisibility(taskChat, true)
    await background(r, taskChat)
    addDoneItem(store, bot.id, taskChat, 'Ship PR', clock + 60 * 60 * 1000)
    const { lifetime } = r.host.collaboratorsForTests()
    const unload = async (id: OrcaSessionId) => {
      await lifetime.stopAgent(id, { cause: 'evict', resting: true })
      await r.host.releaseIdleSession(id)
      expect(r.host.hasSession(id)).toBe(false)
    }
    await unload(NO_TASK_CHAT)
    await unload(dailyChat)
    await unload(startChat)
    await unload(taskChat)

    // Task chat's last activity is an hour newer, so it is under 7 quiet days while the rest are over.
    clock += QUIET_BOT_CHAT_CLOSE_MS - 30 * 60 * 1000
    expect(await closeFinishedBotChat(runtime, bot.id, NO_TASK_CHAT, 'quiet')).toBe(true)
    expectTabPlace(NO_TASK_CHAT, 'closed')
    expect(await closeQuietBotChats(runtime, clock)).toBe(2)
    for (const id of [dailyChat, startChat]) {
      expectTabPlace(id, 'closed')
    }
    expectTabPlace(taskChat, 'background')
    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(1)
    expectTabPlace(taskChat, 'closed')
    expect(await closeQuietBotChats(runtime, clock)).toBe(0)
  })

  it.each(['startup', 'daily'] as const)(
    'closes deleted-bot orphans whose folder workspace survives as an unclaimed bot home in the %s sweep',
    async (sweep) => {
      let clock = HOST_TEST_NOW
      const [orphanChat, keptChat] = [testChatId(14), testChatId(15)]
      const botsRoot = join(tmpdir(), 'orca-test-bots-root')
      const orphanWs = 'fw-deleted-bot'
      const sharedWs = 'fw-shared-folder'
      const { rig: r, runtime, bg } = await setup(NO_TASK_CHAT, () => clock)
      for (const [id, ws] of [
        [orphanChat, orphanWs],
        [keptChat, sharedWs]
      ] as const) {
        expect(await attachChat(r.host, id, `thread-${id}`, botLoc(`folder:${ws}`))).toMatchObject({
          ok: true
        })
        await background(r, id)
        await r.store.pinLaunchDirectory(id, join(botsRoot, 'deleted-bot'))
      }
      bg.folders = [
        { id: orphanWs, folderPath: join(botsRoot, 'deleted-bot') },
        { id: sharedWs, folderPath: '/tmp/shared-folder' }
      ]

      clock += QUIET_BOT_CHAT_CLOSE_MS + 60_000
      const count =
        sweep === 'startup'
          ? await closeFinishedBotChatsOnStart(runtime, botsRoot)
          : await closeQuietBotChats(runtime, clock, undefined, 200, botsRoot)
      expect(count).toBe(1)
      expectTabPlace(orphanChat, 'closed')
      expectTabPlace(keptChat, 'background')
    }
  )
})
