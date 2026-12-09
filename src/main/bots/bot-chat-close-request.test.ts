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

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    rig = db = tmpDir = undefined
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
    const runtime = asStub<OrcaRuntimeService>({
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [bot], assertEnabled: () => {} },
      chatTabPeople: () => [],
      chatTabPersonOf: () => 'owner' as const,
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn(),
      getExistingOrchestrationDb: () => d,
      getOrchestrationDb: () => d,
      listAutomations: () => [],
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      getExternalConversationSeam: () => ({
        linkForSession: (id: string) => (id === THREAD ? { sessionId: id } : undefined)
      })
    })
    const close = async (chatIds: string[]): Promise<BotChatCloseOutcome[]> =>
      asStub<{ chats: BotChatCloseOutcome[] }>(
        await BOT_CHATS_METHODS.find((m) => m.name === 'bots.chats.close')!.handler(
          { bot: bot.name, callerSessionId: ASKING, chatIds },
          asStub<RpcContext>({ runtime, callerScope: { kind: 'host' } })
        )
      ).chats
    const listed = async (all = false) =>
      (await readBotChats(runtime, bot, null, all)).map((row) => [row.id, row.closed])
    return { rig: r, close, listed }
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
})
