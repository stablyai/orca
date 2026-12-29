import { afterEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { OrchestrationRequestEvidence } from '../../../../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { buildRuntimeRequestEnvelope } from '../../../../../../cli/runtime/connection/runtime-request-envelope'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { scaleRecord } from '../../../../agent-session/records/agent-session-scale.test-fixture'
import { settleActiveDispatchesForTask } from '../../../../orchestration/db/dispatch-context/dispatch-completion'
import { createOrchestrationRpcHarness } from '../../orchestration/rpc-test-harness'
import { BOT_CHATS_METHODS } from '../../bots-chats'
import { RpcDispatcher } from '../../../dispatcher'

const harness = createOrchestrationRpcHarness()
afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  harness.cleanup()
})

it('exposes active dispatches only on their own chat and only to callers allowed to see the work', async () => {
  const { runtime, db } = harness.setup(false)
  const first = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
  const second = testOrcaSessionId('00000000-0000-4000-8000-000000000002')
  const outside = testOrcaSessionId('00000000-0000-4000-8000-000000000003')
  const worker = testOrcaSessionId('00000000-0000-4000-8000-000000000004')
  const bot = makeTestBot({ chatSessionId: first })
  const other = makeTestBot({ id: 'other', folderWorkspaceId: 'other-home' })
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const saved = [
    scaleRecord(first, home),
    scaleRecord(second, home),
    scaleRecord(outside, folderWorkspaceKey(other.folderWorkspaceId)),
    scaleRecord(worker, 'worker-worktree')
  ].map((record) => ({ ...record, conversationName: 'Release' }))
  const records = saved.map(agentSessionConversationView)
  const byId = new Map(records.map((record) => [record.sessionId, record]))
  const closed = new Set<string>()
  const store = {
    requireWritableRecord: (id: string) => saved.find((record) => record.sessionId === id)!,
    getConversation: (id: string) => byId.get(id) ?? null,
    listConversations: () => records,
    getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] }),
    isSessionTabRetired: (id: string) => closed.has(id),
    deletedChats: { hasSession: () => false }
  }
  const host = { deps: { store }, publishBackgroundTasks: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads the store and dispatch changes notify this host.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([bot, other])
  vi.spyOn(runtime, 'listAutomationsForScope').mockReturnValue({ automations: [], items: [] })
  vi.spyOn(runtime, 'listAutomationRunsByAutomation').mockReturnValue(new Map())
  const task = db.tasks.createTask({
    runId: 'run_legacy_local',
    spec: 'Private task',
    taskTitle: 'Build'
  })
  const dispatch = db.dispatches.createDispatchContext({
    taskId: task.id,
    creator: { kind: 'session', orcaSessionId: second },
    assigneeHandle: formatOrcaSessionAddress(worker),
    maxDepth: 10
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: BOT_CHATS_METHODS })
  const params = { botId: bot.id, excludeWorkers: true, includeActiveWorkers: true }
  const list = async (env: NodeJS.ProcessEnv, callerSessionId = env.ORCA_AGENT_SESSION_ID) => {
    const method = 'bots.chats'
    const evidence = new OrchestrationRequestEvidence(env).envelopeFor(method, {
      remote: false,
      mutation: false,
      requestId: undefined
    })
    const response = await dispatcher.dispatch({
      id: 'request',
      authToken: 'test',
      method,
      params: { ...params, callerSessionId, all: true },
      ...buildRuntimeRequestEnvelope(method, undefined, undefined, evidence)
    })
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
  const active = [{ dispatchId: dispatch.id, title: 'Build', state: 'running' }]
  const rows = (a: unknown[], b: unknown[], reason?: string) => ({
    chats: expect.arrayContaining([
      expect.objectContaining({ id: first, workers: a }),
      expect.objectContaining({ id: second, workers: b, ...(reason && { closed: true, reason }) })
    ])
  })
  expect(await list({ ORCA_AGENT_SESSION_ID: first })).toMatchObject(rows([], active))
  expect(await list({})).toMatchObject(rows([], active))
  const withoutWork = (result: unknown) => {
    expect(result).toMatchObject({
      chats: expect.arrayContaining([
        expect.objectContaining({ id: first }),
        expect.objectContaining({ id: second })
      ])
    })
    expect(result).not.toHaveProperty('chats.0.workers')
    expect(result).not.toHaveProperty('chats.1.workers')
  }
  const chats = BOT_CHATS_METHODS.find((method) => method.name === 'bots.chats')!
  const shared = await chats.handler(chats.params.parse(params), {
    runtime,
    caller: { kind: 'paired-device', deviceId: 'shared' },
    callerScope: { kind: 'bot-share', accountId: 'teammate', botId: bot.id }
  })
  withoutWork(shared)
  withoutWork(await list({}, first))
  withoutWork(await list({ ORCA_AGENT_SESSION_ID: outside }, first))
  saved[0]!.lease.unreconciled = true
  withoutWork(await list({ ORCA_AGENT_SESSION_ID: first }))
  saved[0]!.lease.unreconciled = false
  for (const env of [
    { ORCA_AGENT_SESSION_ID: outside },
    { ORCA_AGENT_SESSION_ID: worker },
    { ORCA_AGENT_LAUNCH_TOKEN: 'worker-token' },
    { ORCA_TERMINAL_HANDLE: 'unknown' }
  ]) {
    withoutWork(await list(env))
  }
  vi.spyOn(runtime.parts.records, 'resolveTerminalIdentity').mockImplementation((handle) => ({
    handle,
    live: true
  }))
  vi.spyOn(runtime.parts.agents, 'isTerminalRunningAgent').mockResolvedValue(false)
  vi.spyOn(runtime.parts.records, 'teammateOfTerminalHandle').mockImplementation((handle) =>
    handle === 'shared-shell'
      ? { accountId: 'teammate', botId: bot.id, folderWorkspaceId: bot.folderWorkspaceId }
      : null
  )
  expect(await list({ ORCA_TERMINAL_HANDLE: 'owner' })).toMatchObject(rows([], active))
  withoutWork(await list({ ORCA_TERMINAL_HANDLE: 'shared-shell' }))
  withoutWork(await list({ ORCA_TERMINAL_HANDLE: formatOrcaSessionAddress(worker) }))
  withoutWork(await list({ ORCA_AGENT_SESSION_ID: first, ORCA_TERMINAL_HANDLE: 'shared-shell' }))
  const source = byId.get(second)!
  source.location.executionHostId = 'runtime:paired'
  expect(await list({})).toMatchObject(rows([], active, 'other-host'))
  withoutWork(await list({ ORCA_AGENT_SESSION_ID: second }))
  source.location.executionHostId = 'local'
  byId.delete(second)
  expect(await list({})).toMatchObject(rows([], active, 'unverifiable'))
  byId.set(second, source)
  closed.add(second)
  expect(await list({})).toMatchObject(rows(active, [], 'ended'))
  settleActiveDispatchesForTask(db, task.id, 'failed')
  expect(await list({})).toMatchObject(rows([], []))
})
