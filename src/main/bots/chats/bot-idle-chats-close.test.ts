import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_CHATS_CLOSE_IDLE_METHOD } from '../../runtime/rpc/methods/bots-chats-close-idle'
import { readBotChatsNow } from '../../runtime/rpc/methods/bots-chats'
import { BotItemWriteRevisions } from '../items/bot-item-write-revisions'
import { BotItemsStore } from '../items/bot-items-store'
import {
  addDoneItem,
  addOpenItem,
  asRuntime,
  asStub,
  asyncItemsRemote,
  attachChat,
  BG_TASK_CHAT,
  botLoc,
  HOME,
  makeAuto,
  makeBot,
  NO_TASK_CHAT,
  TASK_CHAT,
  testChatId
} from './bot-finished-chat-close.test-fixture'

const DONE_CHAT = testChatId(4)
const AUTOMATION_CHAT = testChatId(5)
const OPEN_ITEM_CHAT = testChatId(6)

describe('bots.chats.closeIdle', () => {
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
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-idle-chats-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const store = (itemsStore = BotItemsStore.open(join(tmpDir, 'bot-items.sqlite')))
    // The rig's own chat is the one that will have a turn running.
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: TASK_CHAT,
      location: botLoc(),
      now: () => HOST_TEST_NOW,
      restartable: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
    )
    const bot = makeBot(HOME)
    const automations: Automation[] = []
    const runtime = asRuntime({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot], assertEnabled: () => {} },
      chatTabPeople: () => ['owner'],
      chatTabPersonOf: () => 'owner' as const,
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      listAutomations: () => automations,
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
    return { r, store, bot, runtime, automations }
  }

  const closeIdle = (
    runtime: ReturnType<typeof asRuntime>,
    botId: string,
    dryRun: boolean,
    caller: RpcContext['caller'] = { kind: 'desktop' }
  ) =>
    BOT_CHATS_CLOSE_IDLE_METHOD.handler(
      { botId, dryRun },
      asStub<RpcContext>({ runtime, caller, callerScope: { kind: 'host' } })
    )

  it('closes only idle tabless side chats, keeping their history, and is a no-op once none are left', async () => {
    const { r, store, bot, runtime, automations } = await setup()
    const background = async (id: typeof TASK_CHAT, thread: string) => {
      expect(await attachChat(r.host, id, thread)).toMatchObject({ ok: true })
      await r.host.setSessionTabVisibility(id, false, undefined, { background: true })
    }
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(HOME, true)
    await r.host.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
    await background(BG_TASK_CHAT, 'thread-idle')
    await background(DONE_CHAT, 'thread-done')
    addDoneItem(store, bot.id, DONE_CHAT)
    await background(OPEN_ITEM_CHAT, 'thread-open-item')
    addOpenItem(store, bot.id, OPEN_ITEM_CHAT)
    await background(AUTOMATION_CHAT, 'thread-automation')
    automations.push(makeAuto('auto-1', bot.id, AUTOMATION_CHAT, true))
    expect(await attachChat(r.host, NO_TASK_CHAT, 'thread-tab')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(NO_TASK_CHAT, true)
    await r.workingSend()

    const place = sessionTabPlaceCheck(readAgentSessionRecordStore()!)
    const kept = [HOME, TASK_CHAT, OPEN_ITEM_CHAT, AUTOMATION_CHAT, NO_TASK_CHAT]
    const places = () => Object.fromEntries(kept.map((id) => [id, place(id)]))
    const before = places()

    await expect(closeIdle(runtime, bot.id, false, { kind: 'local-cli' })).rejects.toThrow(
      'Only the owner'
    )
    expect(await closeIdle(runtime, bot.id, true)).toEqual({ closable: 2, closed: 0 })
    expect(place(BG_TASK_CHAT)).toBe('background')
    expect(place(DONE_CHAT)).toBe('background')

    // A job its agent left running keeps a chat open, and out of the count.
    r.host.deps.readDetachedJobs = async () => 'running'
    expect(await closeIdle(runtime, bot.id, true)).toEqual({ closable: 0, closed: 0 })
    expect(await closeIdle(runtime, bot.id, false)).toEqual({ closable: 0, closed: 0 })
    expect(place(DONE_CHAT)).toBe('background')
    delete r.host.deps.readDetachedJobs

    // Created just now: the owner's close has no quiet wait.
    expect(await closeIdle(runtime, bot.id, false)).toEqual({ closable: 2, closed: 2 })
    expect(place(BG_TASK_CHAT)).toBe('closed')
    expect(place(DONE_CHAT)).toBe('closed')
    expect(places()).toEqual(before)

    const listed = (all: boolean) => readBotChatsNow(runtime, bot, null, all).map((row) => row.id)
    expect(listed(false)).not.toContain(BG_TASK_CHAT)
    expect(listed(true)).toEqual(expect.arrayContaining([BG_TASK_CHAT, DONE_CHAT]))

    expect(await closeIdle(runtime, bot.id, false)).toEqual({ closable: 0, closed: 0 })

    // Without a chat host the owner hears so, not "nothing to close".
    setStructuredAgentSessionHost(null)
    await expect(closeIdle(runtime, bot.id, true)).rejects.toThrow("can't change")
  })
})
