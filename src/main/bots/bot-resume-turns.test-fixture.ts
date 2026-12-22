import { expect } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionMessagePayload } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { claudeCompactionRow } from '../claude/structured/journal/claude-journal-compactions'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { deliver, type BotChatSender } from './bot-chat-delivery'

const sentText = (message: AgentJournalMessageItem): string =>
  message.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

export function botResumeTurns(rig: QueuedMessageTestRig, botId: string) {
  let turnSeq = 0
  const completeTurn = async (
    sendId: string,
    duringTurn?: (turnId: string) => Promise<void>
  ): Promise<void> => {
    turnSeq += 1
    const turnId = `turn-${turnSeq}`
    await rig.settleAccepted(sendId, turnId)
    rig
      .providerEvents()
      .appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-open` },
        { kind: 'turn', turnId, state: 'running', userItemId: `orca:${sendId}` },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await duringTurn?.(turnId)
    rig
      .providerEvents()
      .appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    rig.providerEvents().appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-open` },
      {
        kind: 'turn',
        turnId,
        state: 'completed',
        outcome: 'success',
        userItemId: `orca:${sendId}`
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    rig.providerEvents().publish()
    await rig.host.flushStreamedEvents(SESSION)
  }

  const sendAndComplete = async (
    body: AgentJournalMessageItem,
    {
      internal = false,
      duringTurn
    }: { internal?: boolean; duringTurn?: (turnId: string) => Promise<void> } = {}
  ): Promise<string> => {
    const beforeDispatches = rig.dispatch.mock.calls.length
    const sendId = hostTestOperationId()
    const fence = rig.store.getRecord(SESSION)!.lease.runtimeFence
    const fields = { body: agentSessionMessagePayload(body) }
    const env = rig.envelope(fields, 'agentSession.send', sendId)
    const sent = await rig.host.send(QUEUED_RIG_CALLER, {
      envelope: { ...env, expectedRuntimeFence: fence },
      body,
      ...(internal ? {} : { userSend: true as const })
    })
    if (!sent.ok) {
      throw new Error(`send refused: ${JSON.stringify(sent)}`)
    }
    await eventually(() => expect(rig.dispatch.mock.calls.length).toBe(beforeDispatches + 1))
    const dispatched = rig.dispatch.mock.calls.at(-1)?.[0]
    await completeTurn(sendId, duringTurn)
    return dispatched ? sentText(dispatched.body) : ''
  }

  const deliverAndComplete = async (text: string, from?: BotChatSender): Promise<string> => {
    const beforeDispatches = rig.dispatch.mock.calls.length
    const delivered = deliver(rig.host, rig.host, botId, SESSION, text, from)
    await eventually(() => expect(rig.dispatch.mock.calls.length).toBe(beforeDispatches + 1))
    const dispatched = rig.dispatch.mock.calls.at(-1)?.[0]
    await completeTurn(dispatched!.clientMessageId)
    await delivered
    return dispatched ? sentText(dispatched.body) : ''
  }

  return {
    sendAndComplete,
    deliverAndComplete,
    emitCompaction: async () => {
      rig.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `compact-${++turnSeq}` },
        claudeCompactionRow({
          type: 'system',
          subtype: 'compact_boundary',
          compact_metadata: { pre_tokens: 180_000, post_tokens: 40_000 }
        }),
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE, lifecycle: true }
      )
      rig.providerEvents().publish()
      await rig.host.flushStreamedEvents(SESSION)
    }
  }
}
