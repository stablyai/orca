// A chat with one finished turn, the history a fork copies through.
import { activeProviderContext } from '../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { openStructuredAgentSessionConversationJournal } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import type { rig } from './teammate-tabs.test-support'

type Rig = Awaited<ReturnType<typeof rig>>

/** A finished turn in `sessionId`'s journal, as its agent's transcript import writes one; returns
 *  the answer's item, the one a fork copies through. */
export async function seedFinishedTurn(r: Rig, sessionId: string): Promise<string> {
  const record = r.host.deps.store.getRecord(sessionId)!
  const providerSession = activeProviderContext(record).head!.handle.nativeId
  const identity = (uuid: string) => ({
    provider: 'claude' as const,
    sessionId: providerSession,
    uuid
  })
  const { session } = await openStructuredAgentSessionConversationJournal(
    r.host.deps,
    agentSessionConversationView(record)
  )
  const fence = record.lease.runtimeFence
  await session.journal.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence,
    items: [
      {
        identity: identity('ask'),
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Plan the sprint' }]
        },
        ownerFence: fence
      },
      {
        identity: identity('answer'),
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Here it is' }]
        },
        ownerFence: fence
      }
    ]
  })
  await session.journal.close()
  return agentJournalItemKey(identity('answer'))
}
