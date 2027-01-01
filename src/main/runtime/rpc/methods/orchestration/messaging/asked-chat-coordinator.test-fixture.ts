import { expect, onTestFinished, vi, type Mock } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import { acpStructuredAgentDefinition } from '../../../../../acp/session/acp-structured-agent-definitions'
import { acpLaunchSpecFor } from '../../../../../agent-acp/acp-launch-registry'
import { AgentHookServer } from '../../../../../agent-hooks/server/agent-hook-server'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentsDeclaringNothing } from '../../../../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { installQuestionReconciler } from '../../../../orchestration/mailbox/questions/question-reconciler-install'
import type { QuestionPartyReads } from '../../../../orchestration/mailbox/questions/question-party-facts'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { caller, DOCS_CHAT } from './bot-recipient.test-fixture'
import { workerAskNotices } from './worker-ask-notices'

const OPENCODE = acpStructuredAgentDefinition(acpLaunchSpecFor('opencode')!)
const OPENCODE_CHAT = {
  provider: 'opencode',
  agent: 'opencode',
  providerHandle: undefined,
  accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } }
} as const

/** Reads for a chat that is not receiving, with no terminal or shell open. */
export const IDLE_READS: Omit<QuestionPartyReads, 'chatRunning'> = {
  liveSession: (root) => root,
  chatReceiving: () => null,
  chatHandingOver: () => false,
  terminal: () => null,
  terminalHandingOver: () => false,
  shellOpen: () => false,
  botDeleted: () => false
}

/** A send the agent took, and where its turn stands now. */
export async function recordTurn(
  rig: QueuedMessageTestRig,
  id: string,
  state: 'running' | 'completed' | 'interrupted',
  outcome?: AgentJournalTurnOutcome
): Promise<void> {
  await rig.journal().appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...(state === 'running' ? { state } : { state, outcome, completedAt: HOST_TEST_NOW })
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  // The agent echoes a send only after its turn started, so no idle moment shows in between.
  await rig.settleAccepted(id, id)
}

/** A real chat that coordinates a worker and took its ask in a turn still running. */
export async function setupAskedChat({
  receives = true,
  ...options
}: { receives?: boolean } & Parameters<typeof createQueuedMessageTestRig>[0] = {}) {
  const harness = createOrchestrationRpcHarness()
  const { db, runtime } = harness.setup(false)
  const coordinator = caller(DOCS_CHAT)
  const rig = await createQueuedMessageTestRig({ sessionId: coordinator.sessionId, ...options })
  setStructuredAgentSessionHost(rig.host)
  const duringDecision: Mock<() => void> = vi.fn()
  const { reconciler, stop } = installQuestionReconciler(db, {
    takersBack: Promise.resolve(),
    isShuttingDown: () => getStructuredAgentSessionHost() === null,
    reads: { ...IDLE_READS, chatReceiving: () => (receives ? DOCS_CHAT : null) },
    notices: async (taker) => {
      duringDecision()
      return workerAskNotices(runtime, taker)
    },
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalOfPty: () => null,
    terminalOfPane: () => null,
    subscribePtys: () => () => {},
    subscribePanes: () => () => {}
  })
  onTestFinished(async () => {
    stop()
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    harness.cleanup()
  })
  const run = db.runs.createRun({
    objective: 'Review',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: coordinator.orcaSessionId
  })
  const task = db.tasks.createTask({ spec: 'Ship', runId: run.id })
  const { message } = db.questions.createQuestion({
    runId: run.id,
    dispatchId: createRootDispatch(db, task.id, 'term_worker').id,
    askerHandle: 'term_worker',
    question: 'Ship?'
  })
  const told = () => db.questions.getQuestion(message.id)?.told
  const decided = async () => {
    await rig.host.collaboratorsForTests().clientDelivery.reobserveTurnEnd(DOCS_CHAT)
    await reconciler.settled()
  }

  const first = await rig.workingSend()
  await recordTurn(rig, first, 'running')
  db.inbox.markAsRead([message.id], { kind: 'session', sessionId: DOCS_CHAT })
  await decided()
  expect(told()).toBeNull()
  return { db, rig, first, message, told, decided, reconciler, duringDecision }
}

/** A chat coordinator that took an ask and ended its turn with this work still running. */
export async function setupChatLeavingRunning(
  description: string,
  kind: 'command' | 'agent' | 'workflow' = 'command',
  agent: 'claude' | 'opencode' = 'claude'
) {
  const server = new AgentHookServer()
  const chat = await setupAskedChat({
    ...(agent === 'claude' ? { agent } : { attach: OPENCODE_CHAT }),
    hostDeps: {
      ...(agent === 'opencode' ? { agents: structuredAgentsDeclaringNothing([OPENCODE]) } : {}),
      statusSink: {
        publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
        forget: (subject) => server.dropStructuredStatus(subject),
        publishChildWork: (subject, items, provider, authority) =>
          server.structuredChildWork.ingest(subject, items, provider, authority),
        readChildWork: (subject) => server.structuredChildWork.views(subject),
        readChildWorkRecords: (subject) => server.structuredChildWork.records(subject)
      }
    }
  })
  const handle = { idKind: 'task_id', id: 'task-1' } as const
  const child = {
    handle,
    kind,
    residency: 'background',
    state: 'working',
    description,
    stoppable: true
  } as const
  const publish = (
    ...work: Parameters<QueuedMessageTestRig['host']['publishChildWorkEvidence']>[1]
  ) => chat.rig.host.publishChildWorkEvidence(DOCS_CHAT, work)
  publish({ type: 'live', observedAt: Date.now(), child })
  await recordTurn(chat.rig, chat.first, 'completed', 'success')
  await chat.decided()
  const end = { type: 'ended', observedAt: Date.now(), handle, outcome: 'succeeded' } as const
  return { ...chat, publish, end }
}
