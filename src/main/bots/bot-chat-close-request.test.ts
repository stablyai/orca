import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotChatCloseOutcome } from '../../shared/bots/bot-chat-row'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BOT_CHATS_METHODS, readBotChats } from '../runtime/rpc/methods/bots-chats'
import type { RpcContext } from '../runtime/rpc/core'
import { BotItemsStore } from './bot-items-store'
import { addOpenItem, asyncItemsRemote } from './bot-finished-chat-close.test-fixture'

const HOME = testOrcaSessionId('6c0f5b1e-2a4d-4e8f-9b3a-7d2e1c4b5a00')
const SIDE = testOrcaSessionId('6c0f5b1e-2a4d-4e8f-9b3a-7d2e1c4b5a01')
const ASKING = testOrcaSessionId('6c0f5b1e-2a4d-4e8f-9b3a-7d2e1c4b5a02')
const THREAD = testOrcaSessionId('6c0f5b1e-2a4d-4e8f-9b3a-7d2e1c4b5a03')
const HOME_FOLDER_ID = 'fw-bot-close'

const bot: Bot = {
  id: 'bot-close',
  name: 'Close Bot',
  hostId: 'local',
  folder: 'close-bot',
  folderWorkspaceId: HOME_FOLDER_ID,
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: HOME,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

const otherBot: Bot = {
  ...bot,
  id: 'bot-close-other',
  name: 'Other Bot',
  folder: 'other-bot',
  folderWorkspaceId: 'fw-bot-close-other',
  chatSessionId: testOrcaSessionId('6c0f5b1e-2a4d-4e8f-9b3a-7d2e1c4b5a04')
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stubs for real host/store invariants.
const asStub = <T>(stub: unknown) => stub as T

const location: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: folderWorkspaceKey(HOME_FOLDER_ID),
  workspaceKind: 'folder'
}

const attachChat = async (host: StructuredAgentSessionHost, sessionId: OrcaSessionId) => {
  const attached = await host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` },
      location
    })
  )
  expect(attached).toMatchObject({ ok: true })
  await host.setSessionTabVisibility(sessionId, true)
}

describe('bots.chats.close', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined
  let tmpDir: string | undefined
  let itemsStore: BotItemsStore | undefined

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    itemsStore?.dispose()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = tmpDir = undefined
    itemsStore = undefined
  })

  async function setup() {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-close-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const r = (rig = await createQueuedMessageTestRig({ sessionId: SIDE, location }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(SIDE)?.child?.phase).toBe('ready')
    )
    await r.host.setSessionTabVisibility(SIDE, true)
    for (const id of [HOME, ASKING, THREAD]) {
      await attachChat(r.host, id)
    }
    const store = (itemsStore = BotItemsStore.open(':memory:'))
    let nullItemsStore = false
    let automations: unknown[] = []
    const runtime = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot, otherBot], assertEnabled: () => {} },
      botItems: {
        existingStore: async () => (nullItemsStore ? null : asyncItemsRemote(store))
      },
      chatTabPeople: () => [],
      chatTabPersonOf: () => 'owner' as const,
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      listAutomations: () => automations,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExternalConversationSeam: () => ({
        linkForSession: (id: string) => (id === THREAD ? { sessionId: id } : undefined)
      })
    })
    const close = async (
      chatIds: string[],
      opts: {
        botName?: string
        force?: boolean
        agentCaller?: boolean
        callerSessionId?: string
        /** Verified session the host resolved; `null` = none. Defaults to ASKING for agent callers. */
        verifiedSessionId?: string | null
      } = {}
    ): Promise<BotChatCloseOutcome[]> => {
      const verifiedId = opts.verifiedSessionId === undefined ? ASKING : opts.verifiedSessionId
      return asStub<{ chats: BotChatCloseOutcome[] }>(
        await BOT_CHATS_METHODS.find((m) => m.name === 'bots.chats.close')!.handler(
          {
            bot: opts.botName ?? bot.name,
            callerSessionId: opts.callerSessionId ?? ASKING,
            ...(opts.force ? { force: true } : {}),
            chatIds
          },
          asStub<RpcContext>({
            runtime,
            callerScope: { kind: 'host' },
            ...(opts.agentCaller
              ? {
                  caller: { kind: 'local-cli' },
                  ...(verifiedId === null
                    ? {}
                    : {
                        orchestrationCaller: {
                          sessionId: verifiedId,
                          orcaSessionId: verifiedId,
                          address: `orca_session_id:${verifiedId}`,
                          terminalHandle: '',
                          paneKey: null
                        }
                      })
                }
              : {})
          })
        )
      ).chats
    }
    const listed = async (all = false) =>
      (await readBotChats(runtime, bot, null, all)).map((row) => [row.id, row.closed])
    return {
      rig: r,
      close,
      listed,
      items: store,
      db: d,
      useNullItemsStore: () => {
        nullItemsStore = true
      },
      setAutomations: (next: unknown[]) => {
        automations = next
      }
    }
  }

  it('ends an idle side chat: it leaves the list, takes no mail, and keeps its record', async () => {
    const { rig: r, close, listed } = await setup()
    expect(await listed()).toContainEqual([SIDE, false])

    expect(await close([`chat:${SIDE}`])).toEqual([{ chatId: SIDE, title: null, closed: true }])

    expect((await listed()).map(([id]) => id)).not.toContain(SIDE)
    expect(await listed(true)).toContainEqual([SIDE, true])
    expect(r.host.hasSession(SIDE)).toBe(false)
    expect(await close([SIDE])).toEqual([
      { chatId: SIDE, title: null, closed: true, already: true }
    ])
  })

  it('leaves the Home Chat, the asking chat, a thread chat and a busy chat open', async () => {
    const { rig: r, close, listed } = await setup()
    await r.workingSend()

    const outcomes = await close([HOME, ASKING, THREAD, SIDE])

    expect(outcomes.map((o) => [o.chatId, o.closed])).toEqual([
      [HOME, false],
      [ASKING, false],
      [THREAD, false],
      [SIDE, false]
    ])
    expect(outcomes.every((o) => o.reason)).toBe(true)
    expect(await listed()).toEqual(
      expect.arrayContaining([
        [HOME, false],
        [ASKING, false],
        [THREAD, false],
        [SIDE, false]
      ])
    )
  })

  it('refuses an agent caller with no verified session naming another bot', async () => {
    const { close, listed } = await setup()

    await expect(
      close([SIDE], { botName: otherBot.name, agentCaller: true, verifiedSessionId: null })
    ).rejects.toThrow(/from its own chat/)
    expect(await listed()).toContainEqual([SIDE, false])
  })

  it('refuses a local call with no verified session even for its own bot', async () => {
    const { close, listed } = await setup()

    await expect(close([SIDE], { agentCaller: true, verifiedSessionId: null })).rejects.toThrow(
      /from its own chat/
    )
    expect(await listed()).toContainEqual([SIDE, false])
  })

  it('refuses an agent caller declaring another session than the verified one', async () => {
    const { close, listed } = await setup()

    await expect(
      close([SIDE], {
        agentCaller: true,
        // The other bot's Home session id.
        callerSessionId: testOrcaSessionId('6c0f5b1e-2a4d-4e8f-9b3a-7d2e1c4b5a04')
      })
    ).rejects.toThrow(/cannot act as/)
    expect(await listed()).toContainEqual([SIDE, false])
  })

  it('force does not close the Home, asking, thread or busy chat', async () => {
    const { rig: r, close, listed } = await setup()
    await r.workingSend()

    const outcomes = await close([HOME, ASKING, THREAD, SIDE], { force: true })

    expect(outcomes.map((o) => [o.chatId, o.closed])).toEqual([
      [HOME, false],
      [ASKING, false],
      [THREAD, false],
      [SIDE, false]
    ])
    expect(await listed()).toEqual(
      expect.arrayContaining([
        [HOME, false],
        [ASKING, false],
        [THREAD, false],
        [SIDE, false]
      ])
    )
  })

  it('closes when there is no items store yet', async () => {
    const { close, useNullItemsStore } = await setup()
    useNullItemsStore()

    expect(await close([SIDE])).toEqual([{ chatId: SIDE, title: null, closed: true }])
  })

  it('reports a forced close whose automations stay bound as not handed over', async () => {
    const { close, setAutomations } = await setup()
    setAutomations([
      {
        id: 'auto-1',
        enabled: true,
        bot: { botId: bot.id, runsIn: 'chat', chat: { sessionId: SIDE } }
      }
    ])

    const outcomes = await close([SIDE], { force: true })

    expect(outcomes).toEqual([
      expect.objectContaining({ chatId: SIDE, closed: true, handoverFailed: true })
    ])
    expect(outcomes[0]!.reason).toMatch(/handed over/)
  })

  it('refuses an agent caller closing another bot’s chats, and allows its own', async () => {
    const { close, listed } = await setup()

    await expect(close([SIDE], { botName: otherBot.name, agentCaller: true })).rejects.toThrow(
      'can only close its own chats'
    )
    expect(await listed()).toContainEqual([SIDE, false])

    expect(await close([SIDE], { agentCaller: true })).toEqual([
      { chatId: SIDE, title: null, closed: true }
    ])
  })

  it('leaves a chat holding open items open, unless forced', async () => {
    const { close, listed, items } = await setup()
    addOpenItem(items, bot.id, SIDE)

    const refusedOutcome = await close([SIDE])
    expect(refusedOutcome).toEqual([expect.objectContaining({ chatId: SIDE, closed: false })])
    expect(refusedOutcome[0]!.reason).toMatch(/open items/)
    expect(await listed()).toContainEqual([SIDE, false])

    expect(await close([SIDE], { force: true })).toEqual([
      { chatId: SIDE, title: null, closed: true }
    ])
  })

  it('leaves a chat with running workers open, unless forced', async () => {
    const { close, listed, db } = await setup()
    const run = db.createRun({
      objective: 'side work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: SIDE
    })
    const task = db.createTask({ runId: run.id, spec: 'side work', taskTitle: 'Side task' })
    db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })

    const refusedOutcome = await close([SIDE])
    expect(refusedOutcome).toEqual([expect.objectContaining({ chatId: SIDE, closed: false })])
    expect(refusedOutcome[0]!.reason).toMatch(/running workers/)
    expect(await listed()).toContainEqual([SIDE, false])

    expect(await close([SIDE], { force: true })).toEqual([
      { chatId: SIDE, title: null, closed: true }
    ])
  })
})
