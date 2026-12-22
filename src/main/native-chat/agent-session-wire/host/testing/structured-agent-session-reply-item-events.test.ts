import { afterEach, expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalItemIdentity } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { applyAgentSessionStatusEvent } from '../../../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig
afterEach(() => rig.dispose())

const codex = (turnId: string, ordinal: number): AgentJournalItemIdentity => ({
  provider: 'codex',
  threadId: THREAD,
  turnId,
  ordinal
})
const record = (turnId: string) => codex(turnId, 99)

function turn(turnId: string, state: 'running' | 'completed', opener: AgentJournalItemIdentity) {
  rig.providerEvents().appendLifecycleBatch!(
    `${turnId}:${state}`,
    [
      {
        kind: 'item',
        identity: record(turnId),
        body: { kind: 'turn', turnId, state, userItemId: agentJournalItemKey(opener) },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
}

const settle = (
  clientMessageId: string,
  providerIdentity: AgentJournalItemIdentity,
  joined?: AgentJournalItemIdentity
) =>
  rig.host.settleLateDispatch({
    sessionId: SESSION,
    clientMessageId,
    providerIdentity,
    ...(joined ? { answeredInTurn: { turn: joined, via: 'steer' as const } } : {})
  })

const itemMail: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: {
    message: 'mail-notice',
    mailbox: `orca_session_id:${SESSION}`,
    dispatchId: null,
    messages: [{ messageId: 'msg_item_e7', runId: '', from: 'orca:items' }]
  }
}

/** A chat replying to something else, which was then handed the comment `e7`. */
async function busyWithComment() {
  rig = await createQueuedMessageTestRig()
  const snapshot = new Map<string, AgentSessionStatusSummary>()
  rig.host.subscribeStatus({
    id: 'item',
    emit: (event) => void applyAgentSessionStatusEvent(snapshot, event)
  })
  const first = await rig.workingSend()
  turn('t1', 'running', codex('t1', 0))
  await settle(first, codex('t1', 0))
  const mail = rig.send('Your owner commented', undefined, { internal: true, from: itemMail })
  expect(await mail.result).toMatchObject({ ok: true })
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  const id = rig.dispatch.mock.calls[1]![0].clientMessageId
  const events = () => snapshot.get(SESSION)?.replyItemEvents
  // Handed over is not taken in: the running reply is still about something else.
  expect(events()).toBeUndefined()
  return { id, events, status: () => snapshot.get(SESSION)?.status }
}

it('names a comment once the running reply takes it in, until that reply ends', async () => {
  const { id, events } = await busyWithComment()
  await settle(id, codex('t1', 5), record('t1'))
  await eventually(() => expect(events()).toEqual(['e7']))
  turn('t1', 'completed', codex('t1', 0))
  await eventually(() => expect(events()).toBeUndefined())
})

// Claude keeps it under its own id for the message; Orca sends a refused one again under the send's.
it.each([
  ['kept by the agent for its next reply', codex('t2', 0)],
  ['refused midway and sent again', null]
])('names a comment on the later reply it opens: %s', async (_kind, opener) => {
  const { id, events, status } = await busyWithComment()
  turn('t1', 'completed', codex('t1', 0))
  const own = opener ?? ({ provider: 'orca', clientMessageId: id } as const)
  await settle(id, own)
  turn('t2', 'running', own)
  await eventually(() => expect(events()).toEqual(['e7']))

  // A question of that reply waits on the person; the reply still has the comment.
  rig.providerEvents().appendItem(
    codex('t2', 7),
    {
      kind: 'approval',
      title: 'Run a command',
      detail: null,
      options: [],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(record('t2')) } }
  )
  rig.providerEvents().publish()
  await eventually(() => expect(status()).toBe('attention'))
  expect(events()).toEqual(['e7'])
})
