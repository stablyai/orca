import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionCompactionRow } from '../../shared/agent-session/conversation-context/agent-session-compaction'
import { claudeCompactionRow } from '../claude/structured/journal/claude-journal-compactions'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { QueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'

export function botResumeEvents(rig: QueuedMessageTestRig, agent: 'claude' | 'antigravity') {
  let turnSeq = 0
  const identity = (id: string) =>
    agent === 'claude'
      ? { provider: 'claude' as const, sessionId: THREAD, uuid: id }
      : { provider: 'legacy' as const, agent, sessionId: THREAD, recordId: id }
  const scope = { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  const publish = async () => {
    rig.providerEvents().publish()
    await rig.host.flushStreamedEvents(SESSION)
  }
  const completeTurn = async (
    sendId: string,
    duringTurn?: (turnId: string) => Promise<void>
  ): Promise<void> => {
    const turnId = `turn-${++turnSeq}`
    await rig.settleAccepted(sendId, turnId)
    const events = rig.providerEvents()
    events.appendItem(
      identity(`${turnId}-open`),
      { kind: 'turn', turnId, state: 'running', userItemId: `orca:${sendId}` },
      scope
    )
    await duringTurn?.(turnId)
    events.appendItem(
      identity(`${turnId}-reply`),
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] },
      scope
    )
    events.appendItem(
      identity(`${turnId}-open`),
      {
        kind: 'turn',
        turnId,
        state: 'completed',
        outcome: 'success',
        userItemId: `orca:${sendId}`
      },
      scope
    )
    await publish()
  }

  return {
    completeTurn,
    emitCompaction: async () => {
      rig.providerEvents().appendItem(
        identity(`compact-${++turnSeq}`),
        agent === 'antigravity'
          ? agentSessionCompactionRow()
          : claudeCompactionRow({
              type: 'system',
              subtype: 'compact_boundary',
              compact_metadata: { pre_tokens: 180_000, post_tokens: 40_000 }
            }),
        { ...scope, lifecycle: true }
      )
      await publish()
    }
  }
}
