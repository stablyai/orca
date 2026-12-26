import { expect } from 'vitest'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpLaunchSpecFor } from '../../../../acp/launch/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { AcpTimelineTranslator } from '../../../../acp/timeline/acp-timeline-translator'
import { ANTIGRAVITY_ACP_DIALECT } from '../../../../acp/acp-dialects/antigravity-dialect'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { structuredAgentsDeclaringNothing } from '../../../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { CLAUDE_STRUCTURED_AGENT } from '../../../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../../../codex/structured/launch/codex-structured-agent-definition'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD as THREAD
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'

export const COORDINATOR = testOrcaSessionId('8d2e4f60-1a3b-4c5d-9e7f-0a1b2c3d4e5f')
export const WORKER = testOrcaSessionId('3c1f7a2e-9b4d-4e6a-8f20-6d5b1c9e7a41')
export const EXACT_404_WARNING = '\u26a0 NOT_FOUND (code 404): Requested entity was not found.'

const disposals: (() => Promise<void>)[] = []

export async function disposeSupervisedHarnesses(): Promise<void> {
  setStructuredAgentSessionHost(null)
  while (disposals.length > 0) {
    await disposals.pop()!()
  }
}

export function translateAntigravityTurn(chunks: string[], promptId = 'prompt-1') {
  const lane = new AcpTimelineTranslator({
    sessionId: THREAD,
    dialect: ANTIGRAVITY_ACP_DIALECT,
    agentName: 'Antigravity'
  })
  try {
    lane.openPrompt(promptId, NOW)
    const events = chunks.flatMap((text) =>
      lane.notification(
        'session/update',
        {
          sessionId: THREAD,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
        },
        NOW + 1
      )
    )
    const ended = lane.promptResult(promptId, { stopReason: 'end_turn' }, NOW + 2)
    return { events, ending: ended.find((event) => event.type === 'turn.end') }
  } finally {
    lane.dispose()
  }
}

export async function createSupervisedHarness(options?: {
  agent?: 'antigravity' | 'claude'
  supervised?: boolean
  sessionId?: OrcaSessionId
  queuedAgentMessageOwed?: NonNullable<
    NonNullable<Parameters<typeof createQueuedMessageTestRig>[0]>['hostDeps']
  >['queuedAgentMessageOwed']
}) {
  const agent = options?.agent ?? 'antigravity'
  const sessionId = options?.sessionId ?? WORKER
  const supervised = options?.supervised ?? true
  const agents = structuredAgentsDeclaringNothing([
    acpStructuredAgentDefinition(acpLaunchSpecFor('antigravity')!),
    CLAUDE_STRUCTURED_AGENT,
    CODEX_STRUCTURED_AGENT
  ])
  const failures: StructuredAgentSessionRequestFailure[] = []
  let clock = NOW
  const rig = await createQueuedMessageTestRig({
    sessionId,
    now: () => clock,
    hostDeps: {
      agents,
      ...(options?.queuedAgentMessageOwed
        ? { queuedAgentMessageOwed: options.queuedAgentMessageOwed }
        : {})
    },
    onRequestFailure: (failure) => failures.push(failure),
    attach:
      agent === 'antigravity'
        ? {
            provider: 'antigravity',
            agent: 'antigravity',
            accountHome: { variable: 'GEMINI_HOME', path: '/private-fixture/antigravity' },
            providerHandle: undefined
          }
        : {
            provider: 'claude',
            agent: 'claude',
            accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' },
            providerHandle: { kind: 'claude', sessionId: THREAD, leafUuid: null }
          }
  })
  const db = new OrchestrationDb(':memory:')
  disposals.push(async () => {
    try {
      db.close()
    } catch {
      // Tests may close DB explicitly.
    }
    await rig.dispose()
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(sessionId, true)
  setStructuredAgentSessionHost(host)

  const run = db.runs.createRun({
    objective: 'finish task',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: COORDINATOR
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'complete work' })
  const dispatch = supervised
    ? db.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: formatOrcaSessionAddress(sessionId),
        creator: { kind: 'session', orcaSessionId: COORDINATOR },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
    : null
  const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
  const conversation = await host.conversation(sessionId)
  const journal = conversation.journal
  const fence = () => store.getRecord(sessionId)!.lease.runtimeFence

  async function appendFailedTurn(
    turnId: string,
    errorText: string,
    detail?: string
  ): Promise<{ turnItemId: string; failure: StructuredAgentSessionRequestFailure }> {
    const currentFence = fence()
    const turnKey = { provider: 'orca' as const, clientMessageId: turnId }
    const turnItemId = agentJournalItemKey(turnKey)
    await journal.appendItem(
      turnKey,
      {
        kind: 'turn',
        turnId,
        providerTurnId: turnId,
        state: 'completed',
        outcome: 'failure',
        startedAt: clock,
        completedAt: clock + 1
      },
      { fence: currentFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await journal.appendItem(
      { provider: 'orca', clientMessageId: `${turnId}-status` },
      {
        kind: 'status',
        tone: 'error',
        text: detail ? `${errorText}\n${detail}` : errorText
      },
      { fence: currentFence, turnScope: { kind: 'turn', turnItemId } }
    )
    clock += 10
    await eventually(() =>
      expect(
        failures.some(
          (entry) => entry.kind === 'turn' && entry.id === turnItemId && entry.outcome === 'failure'
        )
      ).toBe(true)
    )
    return {
      turnItemId,
      failure: failures.findLast(
        (entry) => entry.kind === 'turn' && entry.id === turnItemId && entry.outcome === 'failure'
      )!
    }
  }

  async function appendCompletedTurn(turnId: string): Promise<string> {
    const turnKey = { provider: 'orca' as const, clientMessageId: turnId }
    const turnItemId = agentJournalItemKey(turnKey)
    await journal.appendItem(
      turnKey,
      {
        kind: 'turn',
        turnId,
        providerTurnId: turnId,
        state: 'completed',
        outcome: 'success',
        startedAt: clock,
        completedAt: clock + 1
      },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    clock += 10
    return turnItemId
  }

  async function appendRunningTurn(turnId: string): Promise<string> {
    const turnKey = { provider: 'orca' as const, clientMessageId: turnId }
    const turnItemId = agentJournalItemKey(turnKey)
    await journal.appendItem(
      turnKey,
      { kind: 'turn', turnId, providerTurnId: turnId, state: 'running', startedAt: clock },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    return turnItemId
  }

  async function hostContinuations() {
    return (await journal.reads.pendingSubmissions()).filter(
      ({ origin, source }) => origin === 'host' && !source
    )
  }

  function coordinatorMail() {
    return db.db
      .prepare('SELECT id FROM messages WHERE to_handle = ? ORDER BY sequence ASC')
      .all(`run:${run.id}`)
      .map((row) => db.inbox.getMessageById(String(row.id))!)
  }

  function coordinatorMailSource() {
    return {
      kind: 'agent' as const,
      senders: [],
      orchestration: {
        message: 'mail-notice' as const,
        mailbox: `dispatch:${dispatch!.id}`,
        dispatchId: dispatch!.id,
        messages: [{ messageId: 'm1', runId: run.id, from: formatOrcaSessionAddress(COORDINATOR) }]
      }
    }
  }

  async function enqueueQueuedCoordinatorMail(text: string, turnId = 'turn-1') {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: turnId },
      { kind: 'turn', turnId, providerTurnId: turnId, state: 'running', startedAt: clock },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const mail = await rig.send(text, 'queue-if-active', {
      internal: true,
      from: coordinatorMailSource()
    }).result
    expect(mail.ok && 'queued' in mail.value).toBe(true)
  }

  function dispatchedTexts() {
    return rig.dispatch.mock.calls.map(([req]) =>
      req.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
    )
  }

  return {
    rig,
    host,
    store,
    db,
    run,
    task,
    dispatch,
    deps,
    journal,
    failures,
    advanceClock: (ms: number) => {
      clock += ms
    },
    appendFailedTurn,
    appendRunningTurn,
    appendCompletedTurn,
    dispatchedTexts,
    hostContinuations,
    coordinatorMail,
    coordinatorMailSource,
    enqueueQueuedCoordinatorMail
  }
}
