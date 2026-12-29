import { restoreAttachments } from './attachments'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { JournalWriterStep } from '../../native-chat/agent-session-journal/writing/journal-writer-step'
import { estimateStructuredAgentSessionItemBytes } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import type { MigrationBundle } from './migration-bundle'

export async function importMessages(
  host: StructuredAgentSessionHost,
  sessionId: string,
  bundle: Pick<MigrationBundle, 'source' | 'target' | 'transferId'>,
  chat: MigrationBundle['chats'][number]
) {
  const { journal } = await host.conversation(sessionId)
  const record = host.deps.store.getConversation(sessionId)
  if (!record || record.providerHandleChain.length) {
    throw new Error('Destination chat is not new.')
  }
  const fence = record.currentFence
  const messages = [
    ...chat.messages,
    {
      role: 'system' as const,
      observedAt: Date.now(),
      blocks: [
        `Moved from ${bundle.source} to ${bundle.target}. Terminals and running processes were not moved.`
      ]
    }
  ]
  const steps: JournalWriterStep[] = []
  for (const [index, { role, observedAt, blocks }] of messages.entries()) {
    const identity = {
      provider: 'orca' as const,
      clientMessageId: `migration:${bundle.transferId}:${index}`
    }
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role,
      blocks: blocks.map((text) => ({ type: 'text', text }))
    }
    await restoreAttachments(sessionId, body, chat.messages[index]?.attachments)
    steps.push({
      kind: 'item',
      identity,
      body,
      reservedBytes: estimateStructuredAgentSessionItemBytes(identity, body),
      options: { turnScope: AGENT_JOURNAL_THREAD_SCOPE, fence, observedAt, onlyBetweenTurns: true }
    })
  }
  const result = await journal.appendSteps(
    steps,
    () => host.deps.store.getConversation(sessionId)?.currentFence === fence
  )
  if (
    result.failure ||
    result.outcomes.length !== steps.length ||
    result.outcomes.some((step) => step.kind !== 'committed')
  ) {
    throw new Error('Could not restore the chat history.')
  }
}
