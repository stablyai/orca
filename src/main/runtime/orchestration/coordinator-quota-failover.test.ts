import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/journal-store'
import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from './db/orchestration-db'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { nominateQuotaStandby } from './coordinator-quota-failover'
import { transferQuotaCoordinator } from './coordinator-quota-transfer'

const A = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a01')
const B = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a02')
let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
let db: OrchestrationDb | undefined
afterEach(async () => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
})

it.each(['claude', 'codex'] as const)(
  'moves the same Run from %s exactly once without replacing workers or replaying the prompt',
  async (provider) => {
    vi.setSystemTime(HOST_TEST_NOW)
    rig = await createQueuedMessageTestRig({
      sessionId: A,
      ...(provider === 'claude' ? { agent: 'claude' as const } : {})
    })
    const { host } = rig
    setStructuredAgentSessionHost(host)
    const targetProvider = provider === 'claude' ? 'codex' : 'claude'
    expect(
      await host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId: B,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          provider: targetProvider,
          agent: targetProvider,
          providerHandle:
            targetProvider === 'claude'
              ? { kind: 'claude', sessionId: 'target-thread', leafUuid: null }
              : { kind: 'codex', threadId: 'target-thread' },
          accountHome: {
            variable: targetProvider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
            path: '/fixture/standby'
          }
        })
      )
    ).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(host.readStatusSummary(B)?.hostExecutionPhase).toBe('ready'))
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'Synthetic recovery',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: A
    })
    const task = db.createTask({ runId: run.id, spec: 'keep this worker' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: { kind: 'system' },
      maxDepth: 10
    })
    const mail = db.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: `run:${run.id}`,
      subject: 'pending question',
      type: 'question'
    })
    const database = db
    const runtime = {
      getOrchestrationDb: () => database,
      cancelMessageWaiters: () => {},
      withdrawStaleChatMail: () => {}
    }
    const journal = (await host.conversation(A)).journal
    // Default off: an actual journal quota failure does not transfer ownership.
    await appendUsageLimitedTurn(journal, {
      fence: 1,
      resetsAt: Date.now() + 60_000,
      at: Date.now(),
      name: 'disabled'
    })
    await host.currentWork(A)
    expect(db.getRun(run.id)?.consumer_generation).toBe(1)
    expect(() => nominateQuotaStandby(runtime, run.id, A, formatOrcaSessionAddress(A))).toThrow()
    const nomination = {
      runId: run.id,
      generation: 1,
      owner: A,
      standby: B,
      ownerFence: 1,
      standbyFence: 1,
      armedAt: Date.now(),
      after: { ...journal.cursor(), sequence: 0 },
      cancelled: false
    }
    const event = {
      sessionId: A,
      turnId: 'disabled',
      scope: host.deps.store.getRecord(A)!.location,
      outcome: 'failure' as const,
      completedAt: Date.now(),
      journalCursor: journal.cursor()
    }
    for (const [candidate, terminal] of [
      [{ ...nomination, cancelled: true }, event],
      [{ ...nomination, generation: 0 }, event],
      [{ ...nomination, owner: B }, event],
      [{ ...nomination, standby: A }, event],
      [nomination, { ...event, sessionId: B }],
      [nomination, { ...event, turnId: 'foreign-turn' }],
      [nomination, { ...event, completedAt: Date.now() - 60_000 }],
      [nomination, { ...event, journalCursor: nomination.after }],
      [nomination, { ...event, failure: agentSessionFailureFact('providerRejected') }]
    ] as const) {
      expect(await transferQuotaCoordinator(runtime, host, candidate, terminal)).toBe(false)
      expect(db.getRun(run.id)?.consumer_generation).toBe(1)
    }
    nominateQuotaStandby(runtime, run.id, A, formatOrcaSessionAddress(B))
    nominateQuotaStandby(runtime, run.id, A, 'off')
    nominateQuotaStandby(runtime, run.id, A, formatOrcaSessionAddress(B))
    await appendUsageLimitedTurn(journal, {
      fence: 1,
      resetsAt: Date.now() + 60_000,
      at: Date.now(),
      name: 'generic-failure',
      kind: 'providerRejected'
    })
    await host.currentWork(A)
    expect(db.getRun(run.id)?.consumer_generation).toBe(1)
    const workerBefore = db.getDispatchContextById(dispatch.id)
    await appendUsageLimitedTurn(journal, {
      fence: 1,
      resetsAt: Date.now() + 60_000,
      at: Date.now(),
      name: 'fresh-quota'
    })
    await vi.waitFor(() => expect(db?.getRun(run.id)?.coordinator_orca_session_id).toBe(B))
    expect(db.getRun(run.id)?.consumer_generation).toBe(2)
    expect(db.getDispatchContextById(dispatch.id)).toEqual(workerBefore)
    expect(db.getMessageById(mail.id)).toMatchObject({ read: 0, to_handle: `run:${run.id}` })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 1 })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()).toEqual({ n: 1 })
    await vi.waitFor(async () => {
      const history = await host.history({ sessionId: B, direction: 'tail' })
      expect(JSON.stringify(history)).toContain(`You now coordinate existing Run ${run.id}`)
    })
    const history = JSON.stringify(await host.history({ sessionId: B, direction: 'tail' }))
    expect(history).not.toContain('keep this worker')
    expect(host.deps.store.getRecord(A)?.usageLimitContinueCancel?.turnItemId).toContain(
      'fresh-quota'
    )
    expect(() => nominateQuotaStandby(runtime, run.id, A, formatOrcaSessionAddress(B))).toThrow()
    await appendUsageLimitedTurn(journal, {
      fence: 1,
      resetsAt: Date.now() + 60_000,
      at: Date.now(),
      name: 'duplicate-owner'
    })
    expect(db.getRun(run.id)?.consumer_generation).toBe(2)
  }
)

async function appendUsageLimitedTurn(
  journal: AgentSessionJournal,
  cut: { fence: number; resetsAt: number; at: number; name: string; kind?: 'providerRejected' }
) {
  const identity = { provider: 'orca' as const, clientMessageId: cut.name }
  await journal.appendLifecycleBatch({
    settlementId: cut.name,
    fence: cut.fence,
    mutations: [
      {
        kind: 'item',
        identity,
        body: {
          kind: 'turn',
          turnId: cut.name,
          state: 'completed',
          outcome: 'failure',
          startedAt: cut.at,
          completedAt: cut.at
        },
        turnScope: { kind: 'thread' }
      },
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: `${cut.name}-limit` },
        body: {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact(cut.kind ?? 'usageLimitReached', {
              usageLimit: { resetsAt: cut.resetsAt }
            }),
            { surface: 'row' }
          )
        },
        turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(identity) }
      }
    ]
  })
}
