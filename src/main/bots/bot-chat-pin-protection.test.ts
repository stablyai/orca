// A pinned bot chat never closes on its own: not for a finished task, not for 7 quiet days, not in a
// host-start or daily pass, and not when the pin lands while a close is already reading.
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
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { closeFinishedBotChat, QUIET_BOT_CHAT_CLOSE_MS } from './bot-finished-chat-close'
import { closeFinishedBotChatsOnStart, closeQuietBotChats } from './bot-finished-chat-sweeps'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import { BotItemsStore } from './bot-items-store'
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
  newerChats,
  TASK_CHAT
} from './bot-finished-chat-close.test-fixture'

describe('pinned bot chats', () => {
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

  async function setup() {
    let clock = HOST_TEST_NOW
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-pinned-chat-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: TASK_CHAT,
      location: botLoc(),
      now: () => clock,
      restartable: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
    )
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(HOME, true)
    const bot = makeBot(HOME)
    let onItemsRead: (() => void) | undefined
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot], assertEnabled: () => {} },
      requireStore: () => ({
        getFolderWorkspaces: () => [{ id: HOME_FOLDER_ID, folderPath: '/tmp/bots/finish-bot' }],
        getBots: () => [bot],
        getBotsIncludingPending: () => [bot]
      }),
      chatTabPeople: () => ['owner'],
      chatTabPersonOf: () => 'owner' as const,
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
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
        existingStore: async () => asyncItemsRemote(store, () => onItemsRead?.())
      }
    })
    const place = (id: OrcaSessionId) => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)
    const pin = (id: OrcaSessionId, pinned = true) => d.setBotChatPinned(bot.id, id, pinned, clock)
    const backgroundChat = async (id: OrcaSessionId) => {
      if (id !== TASK_CHAT) {
        expect(await attachChat(r.host, id, `thread-${id}`)).toMatchObject({ ok: true })
      }
      await r.host.setSessionTabVisibility(id, false, undefined, { background: true })
    }
    return {
      r,
      store,
      bot,
      runtime,
      place,
      pin,
      backgroundChat,
      advance: (ms: number) => (clock += ms),
      now: () => clock,
      onItemsRead: (fn: (() => void) | undefined) => {
        onItemsRead = fn
      }
    }
  }

  it('keeps a pinned chat through task, quiet, host-start and daily closes; unpinned, it closes', async () => {
    const { store, bot, runtime, place, pin, backgroundChat, advance, now } = await setup()
    await backgroundChat(TASK_CHAT)
    addDoneItem(store, bot.id, TASK_CHAT, 'Ship PR', now())
    pin(TASK_CHAT)

    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    advance(QUIET_BOT_CHAT_CLOSE_MS + 60_000)
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'quiet')).toBe(false)
    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(0)
    expect(await closeQuietBotChats(runtime, now())).toBe(0)
    expect(place(TASK_CHAT)).toBe('background')

    pin(TASK_CHAT, false)
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(true)
    expect(place(TASK_CHAT)).toBe('closed')
  })

  it('keeps a chat pinned while its close reads its items', async () => {
    const { store, bot, runtime, place, pin, backgroundChat, now, onItemsRead } = await setup()
    await backgroundChat(TASK_CHAT)
    addDoneItem(store, bot.id, TASK_CHAT, 'Ship PR', now())
    // The close admitted the chat before this read; the pin lands before it closes.
    onItemsRead(() => pin(TASK_CHAT))

    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(false)
    expect(place(TASK_CHAT)).toBe('background')

    onItemsRead(undefined)
    pin(TASK_CHAT, false)
    expect(await closeFinishedBotChat(runtime, bot.id, TASK_CHAT, 'task')).toBe(true)
  })

  it('spends no slot of the daily pass on pinned chats', async () => {
    const { runtime, place, pin, backgroundChat, advance, now } = await setup()
    const pinned = newerChats(3)
    for (const id of pinned) {
      await backgroundChat(id)
      pin(id)
    }
    await backgroundChat(BG_TASK_CHAT)
    advance(QUIET_BOT_CHAT_CLOSE_MS + 60_000)

    expect(await closeQuietBotChats(runtime, now(), undefined, pinned.length)).toBe(1)
    expect(place(BG_TASK_CHAT)).toBe('closed')
    expect(pinned.map(place)).toEqual(pinned.map(() => 'background'))
  })

  it('spends no slot of the host-start pass on pinned chats', async () => {
    const { store, bot, runtime, place, pin, backgroundChat, advance, now } = await setup()
    await backgroundChat(TASK_CHAT)
    addDoneItem(store, bot.id, TASK_CHAT, 'Ship PR', now())
    advance(60_000)
    const pinned = newerChats(200)
    for (const id of pinned) {
      await backgroundChat(id)
      addDoneItem(store, bot.id, id, 'Ship PR', now())
      pin(id)
    }

    expect(await closeFinishedBotChatsOnStart(runtime)).toBe(1)
    expect(place(TASK_CHAT)).toBe('closed')
    expect(place(pinned[0])).toBe('background')
  })
})
