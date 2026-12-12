// `chat.close` through the real dispatcher, chat host, record store and journal: a closed chat is
// stopped and its tab retired, its history stays readable, and nothing changes on a refusal.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY } from '../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { BotGroupStore } from '../../bots/bot-group-store'
import {
  asRuntime,
  asStub,
  attachChat,
  botLoc,
  HOME,
  makeBot,
  TASK_CHAT
} from '../../bots/bot-finished-chat-close.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../orchestration/db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../orchestration/db/runs/run-coordinator-orca-session'
import { readAgentSessionRecordStore } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../orchestration/mailbox/routing/structured-session-mail-address'
import type { RpcContext } from '../rpc/core'
import { RpcDispatcher } from '../rpc/dispatcher'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { CHAT_METHODS } from '../rpc/methods/agent-conversations/chat-methods'
import { BOT_CHATS_METHODS } from '../rpc/methods/bots-chats'

const PLAIN = testOrcaSessionId('3f0c1d2e-4b5a-4c6d-8e7f-90a1b2c3d4e5')
const UNKNOWN = testOrcaSessionId('3f0c1d2e-4b5a-4c6d-8e7f-90a1b2c3d4ff')
const RETIRED_MEMBER = asStub<typeof PLAIN>('bot-group-member-retired')
const PLAIN_WORKSPACE = folderWorkspaceKey('fw-plain-chats')

type Client = Pick<RpcContext, 'clientKind' | 'clientCapabilities' | 'callerScope'>

let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined
let tmpDir: string | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
  rig = db = tmpDir = undefined
})

/** A plain chat, plus a bot's Home Chat and one side chat, each with its tab open. */
async function setup() {
  tmpDir = mkdtempSync(join(tmpdir(), 'orca-chat-close-'))
  const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
  const r = (rig = await createQueuedMessageTestRig({
    sessionId: PLAIN,
    location: botLoc(PLAIN_WORKSPACE),
    restartable: true
  }))
  setStructuredAgentSessionHost(r.host)
  await eventually(() =>
    expect(r.host.collaboratorsForTests().sessions.get(PLAIN)?.child?.phase).toBe('ready')
  )
  for (const [id, thread] of [
    [HOME, 'thread-home'],
    [TASK_CHAT, 'thread-side']
  ] as const) {
    expect(await attachChat(r.host, id, thread)).toMatchObject({ ok: true })
  }
  expect(await attachChat(r.host, RETIRED_MEMBER, 'thread-member')).toMatchObject({ ok: true })
  for (const id of [PLAIN, HOME, TASK_CHAT, RETIRED_MEMBER]) {
    await r.host.setSessionTabVisibility(id, true)
  }
  new BotGroupStore(d).put({
    id: 'group-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [],
    formerSessionIds: [RETIRED_MEMBER],
    replyMode: { kind: 'all' }
  })
  const bot = makeBot(HOME)
  const closeChatTabs = vi.fn(async () => ({ hostList: true }))
  const runtime = asRuntime({
    getRuntimeId: () => 'runtime-1',
    ensureStructuredAgentSessionHost: async () => {},
    openAgentSessionRecordStore: async () => r.store,
    bots: { list: () => [bot], assertEnabled: () => {} },
    getOrchestrationDb: () => d,
    getExistingOrchestrationDb: () => d,
    listAutomations: () => [],
    lookAround: {
      botOfLook: () => null,
      botOfTidyUp: () => null,
      get: () => ({ runs: [], suggestions: [], dismissals: [], tidyUp: { runs: [] } })
    },
    chatTabPeople: () => ['owner'],
    chatTabPersonOf: () => 'owner',
    closeChatTabs,
    captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
    currentLocalStructuredSessionPresentation: () => null,
    retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
    removeCapturedStructuredSessionSavedTabs: vi.fn(),
    answerLayoutWrite: async (request: () => Promise<object>) => ({
      ...(await request()),
      frameSeq: 0
    })
  })
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...CHAT_METHODS, ...AGENT_CONVERSATION_METHODS, ...BOT_CHATS_METHODS]
  })
  let n = 0
  const call = (method: string, params: unknown, client?: Client) =>
    dispatcher.dispatch({ id: `req-${(n += 1)}`, authToken: '', method, params }, client)
  const place = (id: string) => sessionTabPlaceCheck(readAgentSessionRecordStore()!)(id)
  const finishTurn = async () => {
    const sent = await r.workingSend()
    await r.settleAccepted(sent, 'reply')
    await eventually(() => expect(r.host.readStatusSummary(PLAIN)?.status).toBe('idle'))
  }
  return { r, d, bot, call, place, closeChatTabs, finishTurn }
}

/** An active Run the side chat coordinates; reads who coordinates it now. */
function sideChatRun(d: OrchestrationDb): () => string | null {
  const run = d.createRun({
    objective: 'side work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: TASK_CHAT
  })
  const task = d.createTask({ runId: run.id, spec: 'side work' })
  d.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_side',
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  return () => currentRunCoordinatorOrcaSessionId(d.getRun(run.id)!)
}

const closed = (sessionId: string, alreadyClosed: boolean) => ({
  ok: true,
  result: { closed: true, alreadyClosed, transcriptKept: true, sessionId, orcaSessionId: sessionId }
})

const refused = (code: string, message?: string) => ({
  ok: false,
  error: { code, ...(message ? { message } : {}) }
})

describe('chat.close', () => {
  it('stops an idle chat and retires its tab, keeps its history, and answers a repeat as already closed', async () => {
    const { r, call, place, closeChatTabs, finishTurn } = await setup()
    await finishTurn()

    expect(await call('chat.close', { sessionId: PLAIN })).toMatchObject(closed(PLAIN, false))

    expect(place(PLAIN)).toBe('closed')
    expect(r.host.reads.agentRunning(PLAIN)).toBe(false)
    expect(closeChatTabs).toHaveBeenCalledWith({ people: ['owner'], sessionId: PLAIN })
    const read = await call('agent.read', { id: PLAIN })
    expect(read).toMatchObject({ ok: true, result: { kind: 'chat', orcaSessionId: PLAIN } })
    expect(JSON.stringify(read)).toContain('work on this')

    for (const spelling of [PLAIN, formatOrcaSessionAddress(PLAIN)]) {
      expect(await call('chat.close', { sessionId: spelling })).toMatchObject(closed(PLAIN, true))
    }
    expect(closeChatTabs).toHaveBeenCalledTimes(1)
  })

  it('refuses a working chat without --force, leaving it and its tab as they were, and stops it with --force', async () => {
    const { r, call, place, closeChatTabs } = await setup()
    await r.workingSend()
    await eventually(() => expect(r.host.readStatusSummary(PLAIN)?.status).toBe('working'))

    expect(await call('chat.close', { sessionId: PLAIN })).toMatchObject(
      refused(
        'chat_working',
        `Chat ${PLAIN} is currently working. Wait for its turn to finish, or pass --force to stop and close it.`
      )
    )
    expect(place(PLAIN)).toBe('tab')
    expect(r.host.reads.agentRunning(PLAIN)).toBe(true)
    expect(r.host.readStatusSummary(PLAIN)?.status).toBe('working')
    expect(closeChatTabs).not.toHaveBeenCalled()

    expect(await call('chat.close', { sessionId: PLAIN, force: true })).toMatchObject(
      closed(PLAIN, false)
    )
    expect(place(PLAIN)).toBe('closed')
    expect(r.host.reads.agentRunning(PLAIN)).toBe(false)
  })

  it("refuses a bot's Home Chat even with --force, and closes a side chat so bot chats lists it closed", async () => {
    const { r, bot, call, place, closeChatTabs } = await setup()

    for (const force of [false, true]) {
      expect(await call('chat.close', { sessionId: HOME, force })).toMatchObject(
        refused('chat_is_bot_home', `Cannot close ${bot.name}'s Home Chat.`)
      )
    }
    expect(closeChatTabs).not.toHaveBeenCalled()

    expect(await call('chat.close', { sessionId: TASK_CHAT })).toMatchObject(
      closed(TASK_CHAT, false)
    )

    expect(place(TASK_CHAT)).toBe('closed')
    expect(place(HOME)).toBe('tab')
    expect(r.host.reads.agentRunning(HOME)).toBe(true)
    const open = await call('bots.chats', { botId: bot.id })
    expect(open).toMatchObject({ ok: true })
    expect(JSON.stringify(open)).not.toContain(TASK_CHAT)
    const all = await call('bots.chats', { botId: bot.id, all: true })
    expect(all).toMatchObject({
      ok: true,
      result: {
        chats: expect.arrayContaining([
          expect.objectContaining({ id: TASK_CHAT, closed: true }),
          expect.objectContaining({ id: HOME, closed: false })
        ])
      }
    })
    expect(await call('agent.read', { id: TASK_CHAT })).toMatchObject({
      ok: true,
      result: { kind: 'chat', orcaSessionId: TASK_CHAT }
    })
  })

  it('refuses a terminal agent, an unknown id, a terminal handle and a missing id, changing nothing', async () => {
    const { call, place, closeChatTabs } = await setup()
    const terminalAgent = vi.spyOn(agentHookServer, 'isTerminalAgentId')
    vi.spyOn(agentHookServer, 'terminalAgentIdsOfProviderSession').mockResolvedValue([])

    terminalAgent.mockResolvedValue(true)
    const terminal = await call('chat.close', { sessionId: UNKNOWN })
    expect(terminal).toMatchObject(refused('chat_is_terminal'))
    expect(JSON.stringify(terminal)).toContain('orca terminal close')

    terminalAgent.mockResolvedValue(false)
    expect(await call('chat.close', { sessionId: UNKNOWN, force: true })).toMatchObject(
      refused('agent_unknown')
    )
    expect(await call('chat.close', { sessionId: 'term_1234abcd' })).toMatchObject(
      refused('agent_terminal_handle')
    )
    expect(await call('chat.close', {})).toMatchObject(refused('invalid_argument'))

    expect(closeChatTabs).not.toHaveBeenCalled()
    expect(place(PLAIN)).toBe('tab')
  })

  it('serves a paired CLI without chat read capabilities, refuses phones and teammates, and a former group member', async () => {
    const { call, place } = await setup()

    expect(
      await call(
        'chat.close',
        { sessionId: PLAIN },
        { clientKind: 'mobile', callerScope: { kind: 'mobile' } }
      )
    ).toMatchObject(refused('forbidden'))
    expect(
      await call(
        'chat.close',
        { sessionId: TASK_CHAT },
        {
          clientKind: 'runtime',
          callerScope: {
            kind: 'bot-share',
            botId: makeBot().id,
            accountId: 'usr_mate',
            workspaceTier: true
          }
        }
      )
    ).toMatchObject(refused('forbidden'))
    expect(await call('chat.close', { sessionId: RETIRED_MEMBER, force: true })).toMatchObject({
      ok: false,
      error: { message: 'This bot is no longer a member of the group.' }
    })
    expect(place(PLAIN)).toBe('tab')
    expect(place(TASK_CHAT)).toBe('tab')
    expect(place(RETIRED_MEMBER)).toBe('tab')

    expect(
      await call(
        'chat.close',
        { sessionId: PLAIN },
        {
          clientKind: 'runtime',
          clientCapabilities: [AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY],
          callerScope: { kind: 'runtime-paired', grants: [] }
        }
      )
    ).toMatchObject(closed(PLAIN, false))
    expect(place(PLAIN)).toBe('closed')
  })

  it("retries a side chat's failed Run handover on a repeat close, then answers already closed", async () => {
    const { d, call, place } = await setup()
    const coordinator = sideChatRun(d)
    vi.spyOn(d, 'fenceUnacknowledgedMailboxDeliveries').mockImplementationOnce(() => {
      throw new Error('database is locked')
    })

    expect(await call('chat.close', { sessionId: TASK_CHAT })).toMatchObject(
      refused('agent_unavailable')
    )
    expect(place(TASK_CHAT)).toBe('closed')
    expect(coordinator()).toBe(TASK_CHAT)

    expect(await call('chat.close', { sessionId: TASK_CHAT })).toMatchObject(
      closed(TASK_CHAT, true)
    )
    expect(coordinator()).toBe(HOME)
    expect(await call('chat.close', { sessionId: TASK_CHAT })).toMatchObject(
      closed(TASK_CHAT, true)
    )
  })

  it("hands a side chat's Runs to Home Chat once the start a --force close cut has ended", async () => {
    const { r, d, call } = await setup()
    const coordinator = sideChatRun(d)
    // A restarted host starts the side chat's agent again on its next send; hold that acquire.
    await r.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(r.host)
    r.starts.mockClear()
    const release = r.holdNextStart()
    void r.send('more work', undefined, { sessionId: TASK_CHAT }).result.catch(() => undefined)
    await eventually(() => expect(r.starts).toHaveBeenCalled())

    expect(await call('chat.close', { sessionId: TASK_CHAT, force: true })).toMatchObject(
      closed(TASK_CHAT, false)
    )
    expect(coordinator()).toBe(TASK_CHAT)

    release()
    await eventually(() => expect(coordinator()).toBe(HOME))
  })
})
