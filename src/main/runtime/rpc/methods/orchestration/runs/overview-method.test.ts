import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RpcContext } from '../../../core'
import type { AgentStatusState } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { FleetAgentStatusEvidence } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { OrchestrationOverview } from '../../../../../../shared/orchestration/overview/orchestration-overview'
import { createOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'

const harness = createOrchestrationRpcHarness()
let db: OrchestrationDb
let runtime: OrcaRuntimeService
let ctx: RpcContext
let statuses: FleetAgentStatusEvidence[]

const PANE = {
  coordA: 'tab_a:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  coordB: 'tab_b:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  w1: 'tab_w1:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
  w4: 'tab_w4:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4'
}
const OBSERVED_AT = Date.UTC(2026, 11, 1)
const CHAT_WORKER = `orca_session_id:${HOST_TEST_SESSION}`
const HANDLE_BY_PANE = new Map([
  [PANE.coordA, 'term_coordA'],
  [PANE.coordB, 'term_coordB'],
  [PANE.w1, 'term_w1'],
  [PANE.w4, 'term_w4']
])

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(OBSERVED_AT)
  ;({ db, runtime, ctx } = harness.setup(false))
  statuses = []
  vi.spyOn(runtime, 'getOrchestrationFleetAgentStatusSnapshot').mockImplementation(() => statuses)
  vi.spyOn(runtime, 'getTerminalHandleForPaneKey').mockImplementation(
    (paneKey) => HANDLE_BY_PANE.get(paneKey) ?? null
  )
  vi.spyOn(runtime, 'getTerminalInteractiveWait').mockImplementation(async (handle) =>
    handle === 'term_w1' ? { source: 'prompt-text', reason: 'codex-trust-workspace' } : null
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  harness.cleanup()
})

function hookStatus(
  paneKey: string,
  state: AgentStatusState,
  model: string | null,
  dispatchId?: string
): FleetAgentStatusEvidence {
  const terminalHandle = HANDLE_BY_PANE.get(paneKey)!
  const at = OBSERVED_AT
  return {
    binding: dispatchId
      ? {
          kind: 'worker',
          dispatchId,
          terminalHandle,
          paneKey,
          processIncarnation: `proc_${terminalHandle}`
        }
      : { kind: 'pane', terminalHandle, paneKey, processIncarnation: `proc_${terminalHandle}` },
    clock: { kind: 'observed', at },
    deliveredAt: at,
    activity: {
      paneKey,
      connectionId: null,
      state,
      agentType: 'claude',
      model,
      worktreeId: null,
      restoredUnconfirmed: false,
      providerSessionOnly: false
    }
  }
}

function run(objective: string, coordinatorPane: string): string {
  return db.createRun({
    objective,
    coordinatorHandle: HANDLE_BY_PANE.get(coordinatorPane)!,
    coordinatorPaneKey: coordinatorPane
  }).id
}

function task(runId: string, title: string, status: string): string {
  const id = db.createTask({ runId, spec: title, taskTitle: title }).id
  db.db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, id)
  return id
}

function worker(runId: string, title: string, handle: string, settled = false): string {
  const taskId = db.createTask({ runId, spec: title, taskTitle: title }).id
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId,
    startOptions: {
      agent: 'claude',
      launch: {
        requested: { agent: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' },
        effective: { agent: 'claude', model: 'claude-opus-5-5', effort: 'xhigh' }
      }
    }
  })
  const paneKey = [...HANDLE_BY_PANE].find(([, h]) => h === handle)?.[0] ?? null
  db.db
    .prepare('UPDATE tasks SET status = ? WHERE id = ?')
    .run(settled ? 'completed' : 'dispatched', taskId)
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET status = ?, assignee_handle = ?, assignee_pane_key = ? WHERE id = ?'
    )
    .run(settled ? 'completed' : 'dispatched', handle, paneKey, dispatch.id)
  db.db
    .prepare(
      'UPDATE worker_dispatches SET state = ?, agent_terminal_handle = ? WHERE dispatch_id = ?'
    )
    .run(settled ? 'succeeded' : 'ready', handle, dispatch.id)
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, pane_key, process_incarnation,
          ownership_state, release_state)
       VALUES (?, ?, ?, ?, ?, ?, 'owned', ?)`
    )
    .run(
      `res_${handle}`,
      dispatch.id,
      dispatch.id,
      handle,
      paneKey,
      `proc_${handle}`,
      settled ? 'retained' : 'not_requested'
    )
  return dispatch.id
}

function mail(runId: string, to: string, subject: string): void {
  db.insertMessage({ runId, from: 'term_coordA', to, subject, body: subject, type: 'status' })
}

async function overview(params: Record<string, unknown> = {}): Promise<OrchestrationOverview> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the harness erases method types; orchestration.overview resolves to OrchestrationOverview.
  return (await harness.call('orchestration.overview', params, ctx)) as OrchestrationOverview
}

function swarm() {
  const runA = run('Ship the parser', PANE.coordA)
  task(runA, 'Write docs', 'pending')
  const w3 = worker(runA, 'Old lint pass', 'term_w3', true)
  const w1 = worker(runA, 'Port the parser', 'term_w1')
  mail(runA, `dispatch:${w1}`, 'Also cover CRLF')
  mail(runA, `dispatch:${w1}`, 'And BOMs')
  mail(runA, `run:${runA}`, 'Docs are next')
  const runB = run('Fix flaky CI', PANE.coordB)
  const w4 = worker(runB, 'Bisect the flake', 'term_w4')
  const question = db.createQuestion({
    runId: runB,
    dispatchId: w4,
    askerHandle: 'term_w4',
    question: 'Which base branch?'
  })
  mail(runB, `run:${runB}`, 'Progress note')
  const runC = run('Finished cleanup', PANE.coordA)
  task(runC, 'Done already', 'completed')
  statuses = [
    hookStatus(PANE.coordA, 'working', 'claude-fable-5-2'),
    hookStatus(PANE.coordB, 'waiting', null),
    hookStatus(PANE.w1, 'working', null, w1),
    hookStatus(PANE.w4, 'working', null, w4)
  ]
  return { runA, runB, runC, w1, w3, w4, questionId: question.message.id }
}

describe('orchestration.overview', () => {
  it('groups every active Run with its coordinator, Task counts and workers', async () => {
    const s = swarm()
    const result = await overview()

    expect(result.runs.map((r) => [r.runId, r.status])).toEqual([
      [s.runB, 'active'],
      [s.runA, 'active']
    ])
    const [runB, runA] = result.runs
    expect(runA.coordinator).toMatchObject({
      role: 'coordinator',
      handle: 'term_coordA',
      state: 'working',
      effectiveModel: 'claude-fable-5-2',
      unreadMessages: 1,
      queuedBehindPromptCount: 0
    })
    expect(runA.tasks).toEqual({
      pending: 1,
      ready: 0,
      dispatched: 1,
      completed: 1,
      failed: 0,
      blocked: 0
    })
    expect(runA.workers.map((w) => [w.dispatchId, w.taskTitle, w.state, w.liveness])).toEqual([
      [s.w1, 'Port the parser', 'blocked_on_prompt', 'live'],
      [s.w3, 'Old lint pass', 'unknown', 'unverifiable']
    ])
    expect(runB.workers.map((w) => w.dispatchId)).toEqual([s.w4])
  })

  it('reports prompts, the mail they hold back, pending questions and effective launch', async () => {
    const s = swarm()
    const result = await overview()
    const [runB, runA] = result.runs

    expect(runA.workers[0]).toMatchObject({
      handle: 'term_w1',
      host: 'local',
      prompt: 'codex-trust-workspace',
      unreadMessages: 2,
      queuedBehindPromptCount: 2,
      effectiveModel: 'claude-opus-5-5',
      effectiveEffort: 'xhigh',
      agent: 'claude'
    })
    expect(runB.coordinator).toMatchObject({
      state: 'blocked_on_prompt',
      unreadMessages: 2,
      queuedBehindPromptCount: 2,
      pendingQuestion: 'Which base branch?',
      pendingQuestionId: s.questionId
    })
    expect(runB.workers[0]).toMatchObject({
      state: 'working',
      queuedBehindPromptCount: 0,
      pendingQuestionId: s.questionId
    })
    expect(result.summary).toEqual({
      activeRuns: 2,
      coordinators: { working: 1, idle: 0, blocked_on_prompt: 1, error: 0, stopped: 0, unknown: 0 },
      workers: { working: 1, idle: 0, blocked_on_prompt: 1, error: 0, stopped: 0, unknown: 1 },
      queuedBehindPrompt: 4
    })
  })

  it('keeps only open workers with --active-only and one Run with --run', async () => {
    const s = swarm()

    const active = await overview({ activeOnly: true })
    expect(active.runs.find((r) => r.runId === s.runA)?.workers.map((w) => w.dispatchId)).toEqual([
      s.w1
    ])

    const idle = await overview({ run: s.runC })
    expect(idle.runs.map((r) => [r.runId, r.status, r.workers.length])).toEqual([
      [s.runC, 'idle', 0]
    ])
    await expect(overview({ run: 'run_missing' })).rejects.toMatchObject({
      code: 'run_not_found'
    })
  })

  it('never marks mail read or delivered, nor writes any row', async () => {
    swarm()
    const changes = () => db.db.prepare('SELECT total_changes() AS n').get()?.n
    const mailState = () =>
      db.db.prepare('SELECT id, read, delivered_at FROM messages ORDER BY sequence').all()
    const before = { changes: changes(), mail: mailState() }

    await overview()
    await overview({ activeOnly: true })

    expect({ changes: changes(), mail: mailState() }).toEqual(before)
    expect(before.mail.every((m) => m.read === 0)).toBe(true)
  })

  it('observes chat workers without installing the chat host', async () => {
    const runId = run('Chat swarm', PANE.coordA)
    const dispatchId = worker(runId, 'Chat task', CHAT_WORKER)
    const ensureHost = vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()

    const [chatRun] = (await overview()).runs

    expect(ensureHost).not.toHaveBeenCalled()
    expect(chatRun.workers).toMatchObject([
      { dispatchId, liveness: 'unverifiable', state: 'unknown' }
    ])
  })

  it('derives coordinator state only from confirmed status or a live prompt probe', async () => {
    const restored = run('Restored after restart', PANE.coordA)
    const unbound = run('Pane runs another process', PANE.coordB)
    mail(restored, `run:${restored}`, 'Queued')
    mail(unbound, `run:${unbound}`, 'Queued')
    const restoredStatus = hookStatus(PANE.coordA, 'waiting', null)
    statuses = [
      { ...restoredStatus, activity: { ...restoredStatus.activity, restoredUnconfirmed: true } },
      {
        ...hookStatus(PANE.coordB, 'waiting', null),
        binding: { kind: 'unresolved', reason: 'stale_incarnation' }
      }
    ]
    const coordinator = async (runId: string) =>
      (await overview()).runs.find((r) => r.runId === runId)?.coordinator

    expect(await coordinator(restored)).toMatchObject({
      state: 'unknown',
      unreadMessages: 1,
      queuedBehindPromptCount: 0
    })
    expect(await coordinator(unbound)).toMatchObject({
      state: 'unknown',
      queuedBehindPromptCount: 0
    })

    vi.mocked(runtime.getTerminalInteractiveWait).mockResolvedValue({
      source: 'prompt-text',
      reason: 'agent-trust-workspace'
    })
    expect(await coordinator(restored)).toMatchObject({
      state: 'blocked_on_prompt',
      prompt: 'agent-trust-workspace',
      queuedBehindPromptCount: 1
    })
  })

  it('reads worker outcomes in the same SQL snapshot as the Task counts', async () => {
    const s = swarm()
    statuses = statuses.map((status) =>
      status.activity.paneKey === PANE.w4 ? hookStatus(PANE.w4, 'done', null, s.w4) : status
    )
    const reader = orchestrationReader()
    const read = reader.read.bind(reader)
    vi.spyOn(reader, 'read').mockImplementation(async (connection, name, args, signal) => {
      const value = await read(connection, name, args, signal)
      // A failed report commits just after the overview's own read.
      if (name === 'orchestrationOverviewRows') {
        expect(
          db.settleWorkerReport({
            taskId: db.getDispatchContextById(s.w4)!.task_id,
            dispatchId: s.w4,
            outcome: 'failed',
            result: 'flake reproduced nowhere',
            observation: { id: 'report_w4', authorityId: 'home', homeReceivedAt: OBSERVED_AT }
          })
        ).toMatchObject({ action: 'settled', outcome: 'failed' })
      }
      return value
    })

    const [runB] = (await overview()).runs

    expect(runB.tasks).toMatchObject({ dispatched: 1, failed: 0 })
    expect(runB.workers).toMatchObject([{ dispatchId: s.w4, state: 'idle' }])
  })

  it('reports a coordinator chat with an unreadable /clear successor as unknown, a closed one as stopped', async () => {
    const chat = (uuid: string) => {
      const sessionId = createOrcaSessionId(() => uuid)
      return {
        sessionId,
        record: agentSessionConversationView(
          agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
        )
      }
    }
    const cleared = chat('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1')
    const closed = chat('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2')
    const records = [
      {
        ...cleared.record,
        conversationCommand: {
          command: 'clear' as const,
          operationId: 'op-clear',
          callerKey: 'caller-clear',
          phase: 'committed' as const,
          state: 'completed' as const,
          replacementSessionId: createOrcaSessionId(() => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3')
        }
      },
      closed.record
    ]
    const host = {
      deps: {
        store: {
          getConversation: (id: string) => records.find((r) => r.sessionId === id) ?? null,
          listConversations: () => records,
          isSessionTabRetired: (id: string) => id === closed.sessionId
        }
      },
      readStatusSummary: () => undefined
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements the record reads lineage and custody use.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    const chatRun = (objective: string, sessionId: typeof cleared.sessionId) => {
      const runId = db.createRun({
        objective,
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: sessionId
      }).id
      task(runId, objective, 'pending')
      return runId
    }
    const unverifiable = chatRun('Cleared coordinator', cleared.sessionId)
    const ended = chatRun('Closed coordinator', closed.sessionId)

    const states = Object.fromEntries(
      (await overview()).runs.map((r) => [r.runId, r.coordinator.state])
    )

    expect(states).toEqual({ [unverifiable]: 'unknown', [ended]: 'stopped' })
  })

  describe('with a live chat worker', () => {
    let rig: QueuedMessageTestRig | null = null

    afterEach(async () => {
      setStructuredAgentSessionHost(null)
      await rig?.dispose()
      rig = null
    })

    it('reports the effort the chat holds now, not the one its launch confirmed', async () => {
      rig = await createQueuedMessageTestRig({
        agent: 'claude',
        restartable: true,
        probeOwner: async () => ({ outcome: 'pid-absent' }),
        hostDeps: {
          resolveSwitchAccountHome: async () => ({
            variable: 'CODEX_HOME',
            path: '/private-fixture/codex'
          })
        }
      })
      setStructuredAgentSessionHost(rig.host)
      const runId = run('Chat swarm', PANE.coordA)
      worker(runId, 'Chat task', CHAT_WORKER)
      const effort = async () => (await overview()).runs[0].workers[0].effectiveEffort
      expect(
        await rig.host.setOption(QUEUED_RIG_CALLER, {
          envelope: rig.envelope(
            { key: 'effort', value: 'high' },
            'agentSession.setOption',
            hostTestOperationId()
          ),
          key: 'effort',
          value: 'high'
        })
      ).toMatchObject({ ok: true })
      expect(await effort()).toBe('high')

      // Switching agents drops the chat's saved picks, so it now runs codex's default effort.
      const switched = rig.send('Continue on codex', undefined, {
        targetSelection: { agent: 'codex' }
      })
      expect(await switched.result).toMatchObject({ ok: true })
      await eventually(() =>
        expect(rig!.store.getRecord(HOST_TEST_SESSION)?.provider).toBe('codex')
      )

      expect((await overview()).runs[0].workers[0]).toMatchObject({
        agent: 'codex',
        effectiveModel: null,
        effectiveEffort: null
      })
    })
  })
})
