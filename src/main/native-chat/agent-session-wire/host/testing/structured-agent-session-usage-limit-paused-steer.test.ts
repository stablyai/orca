import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

// Turn R hits a usage limit while a send of Orca's own (no card kept) was steered into it and paused
// before it reached the agent. R's cut is still the chat's to continue after the reset: the paused
// send never ran, so it is no request past R (journalSqlPausedWithinTurn).
it('keeps a usage-limited turn continuable past a send the pause refused during it', async () => {
  rig = await createQueuedMessageTestRig()
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  const turn = { provider: 'orca' as const, clientMessageId: 'r' }
  const r = { kind: 'turn' as const, turnId: 'r', providerTurnId: 'r', startedAt: 1 }
  await journal.appendItem(
    turn,
    { ...r, state: 'running' },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'Also this.' }]
  }
  await journal.write({
    kind: 'submission',
    input: {
      clientMessageId: 'mail',
      body,
      payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, body),
      fence,
      handoverRecorded: true,
      origin: 'host'
    }
  })
  await journal.write({
    kind: 'dispatch',
    input: {
      clientMessageId: 'mail',
      fence,
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
          selection: { which: 'model', model: 'Gemini 4 Neon' }
        }),
        { surface: 'rejection' }
      )
    }
  })
  const completedAt = Date.now() + 60_000
  await journal.appendItem(
    turn,
    { ...r, state: 'completed', outcome: 'failure', completedAt },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const resetsAt = completedAt + 3_600_000
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'r-limit' },
    {
      kind: 'status',
      ...agentSessionFailureWords(
        agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } }),
        {
          surface: 'row'
        }
      )
    },
    { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
  expect(await journal.reads.usageLimitCut()).toMatchObject({
    turnItemId: agentJournalItemKey(turn),
    resetsAt
  })
})
