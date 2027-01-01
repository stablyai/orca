import { afterEach, describe, expect, it } from 'vitest'
import { AGY_HOST_SELECTION } from '../../../../antigravity/accounts/agy-account-selection'
import { acpLaunchSpecFor } from '../../../../agent-acp/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionHandingOver } from '../../delivery/structured-agent-session-handing-over'
import { structuredAgentsDeclaringNothing } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestSendParams
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// A card the person queued before a restart waits for them; the chat must say so instead of
// showing a queue that silently never sends while other agents' mail runs past it.
let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

function journal() {
  return rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
}

async function runningTurn(id: string) {
  await journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      state: 'running'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

/** The restarted host starts a fresh agent process for the send. */
async function dispatched(id: string) {
  await eventually(async () => {
    if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      rig.proveOpen()
    }
    expect(rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === id)).toBe(true)
  })
  // Changing accounts during admission can replace the child before it receives the send.
  await structuredAgentSessionHandingOver(journal()).get(id)?.input?.finalization.completion
}

describe('a queue held across a restart', () => {
  it('keeps the restart account check across an unrun requeue and blocks redelivery on another account', async () => {
    const select = (id: string | null) =>
      AGY_HOST_SELECTION.note({ selectedAccountId: id, accounts: [] })
    select('a')
    try {
      rig = await createQueuedMessageTestRig({
        restartable: true,
        hostDeps: {
          agents: structuredAgentsDeclaringNothing([
            acpStructuredAgentDefinition(acpLaunchSpecFor('antigravity')!)
          ])
        },
        attach: {
          provider: 'antigravity',
          agent: 'antigravity',
          providerHandle: undefined,
          accountHome: { variable: 'GEMINI_HOME', path: '/private-fixture/antigravity' }
        },
        accountKey: () => AGY_HOST_SELECTION.current() ?? ''
      })
      const working = await rig.workingSend()
      await dispatched(working)
      await rig.settleAccepted(working, 'working')
      await runningTurn(working)

      const params = hostTestSendParams('Continue after restart')
      params.envelope.expectedRuntimeFence = rig.store.getRecord(SESSION)!.lease.runtimeFence
      const cardId = params.envelope.clientOperationId
      expect(
        await rig.host.send(
          { callerKey: 'trusted-local:restart-continuation' },
          { ...params, continuation: true }
        )
      ).toMatchObject({ ok: true, value: { queued: { messageId: cardId } } })

      await journal().appendItem(
        { provider: 'codex', threadId: THREAD, turnId: `turn-of-${working}`, ordinal: 0 },
        {
          kind: 'turn',
          turnId: `turn-of-${working}`,
          startedAt: HOST_TEST_NOW,
          completedAt: HOST_TEST_NOW + 1,
          userItemId: agentJournalSubmissionKey(working),
          state: 'completed',
          outcome: 'success'
        },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )

      let firstId = ''
      await eventually(async () => {
        const first = await rig.handoff(cardId)
        expect(first).toMatchObject({ dispatchState: 'pending' })
        expect(first?.clientMessageId).not.toBe(cardId)
        firstId = first!.clientMessageId
      })
      await dispatched(firstId)

      select('b')
      await rig.host.mutations.settleLateDispatch({
        sessionId: SESSION,
        clientMessageId: firstId,
        state: 'rejected',
        unrun: true,
        ...agentSessionFailureWords(agentSessionFailureFact('notDelivered'), {
          surface: 'rejection'
        })
      })

      let redeliveredId = ''
      await eventually(async () => {
        if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
          rig.proveOpen()
        }
        const redelivered = await rig.handoff(cardId)
        expect(redelivered?.clientMessageId).not.toBe(firstId)
        expect(redelivered).toMatchObject({
          dispatchState: 'rejected',
          rejection: expect.objectContaining({ kind: 'accountSwitchInProgress' })
        })
        redeliveredId = redelivered!.clientMessageId
      })
      expect(rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === redeliveredId)).toBe(
        false
      )
    } finally {
      select(null)
    }
  })
})
