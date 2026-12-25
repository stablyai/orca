import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import type { QueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'

export const TURN: AgentJournalItemIdentity = {
  provider: 'codex',
  threadId: THREAD,
  turnId: 'unfinished',
  ordinal: 1
}
const TURN_KEY = agentJournalItemKey(TURN)
const IN_TURN = { kind: 'turn' as const, turnItemId: TURN_KEY }
const APPROVAL: AgentJournalItemIdentity = { ...TURN, ordinal: 2 }
export async function leaveUnfinishedWork(
  current: QueuedMessageTestRig,
  options: { prompt?: true } = {}
): Promise<void> {
  const events = current.providerEvents()
  events.appendItem(
    TURN,
    { kind: 'turn', turnId: 'unfinished', state: 'running' },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  if (options.prompt) {
    events.appendItem(
      APPROVAL,
      {
        kind: 'approval',
        title: 'Run command?',
        detail: null,
        options: [{ id: 'yes', label: 'Allow' }],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      },
      { turnScope: IN_TURN }
    )
  }
  await current.host.flushStreamedEvents(SESSION)
}
