import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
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
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { botChatMailReachNow, readBotChats } from '../runtime/rpc/methods/bots-chats'
import { closeBotChat } from './bot-chat-close'

const HOME = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c3100')
const SIDE_CHAT = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c3101')
const OTHER_CHAT = testOrcaSessionId('9a1c4c55-1f7e-4c55-9d43-1b1a8c3c3102')
const HOME_FOLDER_ID = 'fw-bot-3100'

const makeBot = (): Bot => ({
  id: 'bot-3100',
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
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stubs for real host/store invariants.
const asRuntime = (stub: unknown) => stub as OrcaRuntimeService

const botLoc = (): AgentSessionExecutionLocation => ({
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: folderWorkspaceKey(HOME_FOLDER_ID),
  workspaceKind: 'folder'
})

const attachChat = (host: StructuredAgentSessionHost, sessionId: OrcaSessionId, thread: string) =>
  host.attach(
    QUEUED_RIG_CALLER,
    hostTestAttachParams(null, {
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      providerHandle: { kind: 'codex', threadId: thread },
      location: botLoc()
    })
  )

describe('closeBotChat', () => {
  let rig: QueuedMessageTestRig | undefined
  let db: OrchestrationDb | undefined

  afterEach(async () => {
    vi.restoreAllMocks()
    setStructuredAgentSessionHost(null)
    await rig?.dispose()
    db?.close()
    rig = db = undefined
  })

  async function setup() {
    db = new OrchestrationDb(':memory:')
    const r = (rig = await createQueuedMessageTestRig({ sessionId: SIDE_CHAT, location: botLoc() }))
    setStructuredAgentSessionHost(r.host)
    await eventually(() =>
      expect(r.host.collaboratorsForTests().sessions.get(SIDE_CHAT)?.child?.phase).toBe('ready')
    )
    await r.host.setSessionTabVisibility(SIDE_CHAT, true)
    expect(await attachChat(r.host, HOME, 'thread-home')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(HOME, true)
    expect(await attachChat(r.host, OTHER_CHAT, 'thread-other')).toMatchObject({ ok: true })
    await r.host.setSessionTabVisibility(OTHER_CHAT, true)
    const bot = makeBot()
    const d = db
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
      listAutomations: () => [],
      lookAround: {
        botOfLook: () => null,
        botOfTidyUp: () => null,
        get: () => ({ runs: [], suggestions: [], dismissals: [], tidyUp: { runs: [] } })
      }
    })
    return { rig: r, bot, runtime }
  }

  it('stops the agent, hides the chat, refuses mail to it and keeps its record', async () => {
    const { rig: r, bot, runtime } = await setup()
    await r.store.setUserConversationName(SIDE_CHAT, 'Fix tab cleanup', 'rename')

    const outcome = await closeBotChat(runtime, bot, SIDE_CHAT, { callerSessionId: OTHER_CHAT })

    expect(outcome).toEqual({ ok: true, title: 'Fix tab cleanup' })
    const reader = readAgentSessionRecordStore()!
    expect(r.host.hasSession(SIDE_CHAT)).toBe(false)
    expect(sessionTabPlaceCheck(reader)(SIDE_CHAT)).toBe('closed')
    expect(botChatMailReachNow(runtime, bot, SIDE_CHAT)).toEqual({ kind: 'closed' })
    expect(reader.getRecord(SIDE_CHAT)?.conversationName).toBe('Fix tab cleanup')
    const listed = await readBotChats(runtime, bot, null)
    expect(listed.map((row) => row.id)).not.toContain(SIDE_CHAT)
    const everything = await readBotChats(runtime, bot, null, true)
    expect(everything.find((row) => row.id === SIDE_CHAT)).toMatchObject({
      closed: true,
      reason: 'ended'
    })
  })

  it('refuses the Home Chat, the asking chat, an unknown chat and one already closed', async () => {
    const { bot, runtime } = await setup()

    expect(await closeBotChat(runtime, bot, HOME, {})).toMatchObject({ ok: false, why: 'home' })
    expect(
      await closeBotChat(runtime, bot, SIDE_CHAT, { callerSessionId: SIDE_CHAT })
    ).toMatchObject({ ok: false, why: 'self' })
    expect(await closeBotChat(runtime, bot, 'not-a-chat', {})).toMatchObject({
      ok: false,
      why: 'not-found'
    })
    expect(await closeBotChat(runtime, bot, SIDE_CHAT, {})).toMatchObject({ ok: true })
    expect(await closeBotChat(runtime, bot, SIDE_CHAT, {})).toMatchObject({
      ok: false,
      why: 'already-closed'
    })
  })

  it('leaves a chat that is working a turn alone unless forced', async () => {
    const { rig: r, bot, runtime } = await setup()
    await r.workingSend()

    expect(await closeBotChat(runtime, bot, SIDE_CHAT, {})).toMatchObject({
      ok: false,
      why: 'working'
    })
    expect(r.host.hasSession(SIDE_CHAT)).toBe(true)

    expect(await closeBotChat(runtime, bot, SIDE_CHAT, { force: true })).toMatchObject({ ok: true })
    expect(r.host.hasSession(SIDE_CHAT)).toBe(false)
  })

  it('reports unknown work as a failed close, not as a running turn', async () => {
    const { rig: r, bot, runtime } = await setup()
    vi.spyOn(r.host, 'close').mockImplementation(async (_id, _mode, admit) => {
      admit?.({ sessionId: null, state: 'unknown' })
    })

    const outcome = await closeBotChat(runtime, bot, SIDE_CHAT, {})

    expect(outcome).toMatchObject({ ok: false, why: 'failed' })
    expect(JSON.stringify(outcome)).not.toContain('--force')
  })

  it('lists only the chats idle for the window, never one with a turn running', async () => {
    const { rig: r, bot, runtime } = await setup()
    // The rig stamps every record at this instant, so the clock is read two hours after it.
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000 + 2 * 3_600_000)

    const hour = await readBotChats(runtime, bot, null, false, 3_600_000)
    expect(hour.map((row) => row.id)).toEqual(expect.arrayContaining([HOME, SIDE_CHAT, OTHER_CHAT]))
    expect(await readBotChats(runtime, bot, null, false, 3 * 3_600_000)).toEqual([])

    await r.workingSend()
    const afterSend = await readBotChats(runtime, bot, null, false, 0)
    expect(afterSend.map((row) => row.id)).not.toContain(SIDE_CHAT)
    expect(afterSend.map((row) => row.id)).toContain(OTHER_CHAT)
  })
})
