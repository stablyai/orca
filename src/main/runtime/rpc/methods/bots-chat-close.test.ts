import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../orchestration/mailbox/routing/structured-session-mail-address'
import type { RpcContext } from '../core'
import {
  asRuntime,
  asStub,
  attachChat,
  botLoc,
  HOME,
  HOME_FOLDER_ID,
  makeBot,
  TASK_CHAT
} from '../../../bots/bot-finished-chat-close.test-fixture'
import { BOT_CHAT_CLOSE_METHODS } from './bots-chat-close'

const closeMethod = BOT_CHAT_CLOSE_METHODS.find((m) => m.name === 'bots.chats.close')!

describe('bots.chats.close', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let tmpDir: string | undefined

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = tmpDir = undefined
  })

  /** A bot whose Home and one side chat run on this host; the side chat has no tab. */
  async function setup() {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-close-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const r = (rig = await createQueuedMessageTestRig({
      sessionId: TASK_CHAT,
      location: botLoc(),
      restartable: true
    }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
    )
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(HOME, true)
    await r.host.setSessionTabVisibility(TASK_CHAT, false, undefined, { background: true })
    const bot = makeBot(HOME)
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
      getExternalConversationSeam: () => ({ linkForSession: () => undefined })
    })
    const owner = asStub<RpcContext>({ runtime, callerScope: { kind: 'host' } })
    const place = (id: string) => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)
    return { rig: r, bot, owner, place }
  }

  it('closes an idle side chat, keeping it for bots.chats.open', async () => {
    const { bot, owner, place } = await setup()
    expect(
      await closeMethod.handler({ bot: bot.name, chatId: `chat:${TASK_CHAT}` }, owner)
    ).toMatchObject({ bot: bot.name, chatId: TASK_CHAT, closed: true })
    expect(place(TASK_CHAT)).toBe('closed')
    // A second close of a chat already closed is not an error.
    await expect(
      closeMethod.handler({ bot: bot.name, chatId: TASK_CHAT }, owner)
    ).resolves.toBeTruthy()
  })

  it('refuses the Home Chat and a chat open in a tab', async () => {
    const { rig: r, bot, owner, place } = await setup()
    await expect(closeMethod.handler({ bot: bot.name, chatId: HOME }, owner)).rejects.toThrow(
      'That is a Home Chat'
    )
    await r.host.setSessionTabVisibility(TASK_CHAT, true)
    await expect(closeMethod.handler({ bot: bot.name, chatId: TASK_CHAT }, owner)).rejects.toThrow(
      'open in a tab'
    )
    expect(place(HOME)).toBe('tab')
    expect(place(TASK_CHAT)).toBe('tab')
  })
})
