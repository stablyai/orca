import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionTurnCompletionEvent } from '../../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import { agentSessionSendBodyFingerprint } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

// Turn R runs; a send of Orca's own (no card kept) joins it and is paused before it reached the
// agent, either after R's end or while R still runs. R stays the chat's request: the completion feed
// announces R's own end and nothing of the send, and R's usage-limit cut is still the one continued.
async function chatWithPausedSteer(order: 'refused-after-end' | 'refused-before-end') {
  rig = await createQueuedMessageTestRig()
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const completions: AgentSessionTurnCompletionEvent[] = []
  host.subscribeTurnCompletions({ id: 'test', emit: (event) => completions.push(event) })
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
  const refuse = () =>
    journal.write({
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
  const resetsAt = HOST_TEST_NOW + 3_600_000
  const endR = async () => {
    // The limit inside R, then R's end, as the provider records them.
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'r-limit' },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
    )
    await journal.appendItem(
      turn,
      { ...r, state: 'completed', outcome: 'failure', completedAt: 2 },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
  if (order === 'refused-before-end') {
    await refuse()
    await endR()
  } else {
    await endR()
    await refuse()
  }
  return { journal, completions, turnItemId: agentJournalItemKey(turn), resetsAt }
}

it.each(['refused-after-end', 'refused-before-end'] as const)(
  'keeps the joined turn’s usage-limit cut and its own end when the paused send is %s',
  async (order) => {
    const chat = await chatWithPausedSteer(order)
    expect(await chat.journal.reads.usageLimitCut()).toMatchObject({
      turnItemId: chat.turnItemId,
      resetsAt: chat.resetsAt
    })
    // The feed announces R's own end, once, and nothing of the paused send.
    await eventually(() =>
      expect(
        chat.completions.flatMap((event) =>
          event.type === 'completion' ? [[event.completion.turnId, event.completion.outcome]] : []
        )
      ).toEqual([['r', 'failure']])
    )
  }
)
