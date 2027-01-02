import { createMoveNoteObserver } from '../recovery/structured-agent-session-move-note'
import { forgetProviderRelayRunVerdict } from '../../../provider-relay/app-provider-relays'
import { takeProviderRelayFrontRefused } from '../../../provider-relay/provider-relay-front-pins'
import { observeNativeChatPromptSubmissions } from '../../../telemetry/native-chat-prompt-submissions'
import { observeChatSwitch } from '../../../telemetry/native-chat-switch-outcome'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import { StructuredAgentSessionConversations } from './structured-agent-session-conversations'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type { StructuredAgentSessionConversationDelivery } from '../delivery/structured-agent-session-host-delivery'
import { deferredStructuredAgentSessionLogger } from './structured-agent-session-logger'

/** Resolve collaborators only when called: host fields are wired before constructor initialization. */
export function createStructuredAgentSessionPublicationWiring(input: {
  client: () => StructuredAgentSessionClientDelivery
  delivery: () => StructuredAgentSessionConversationDelivery
  opened: (id: string) => void
  workChanged?: (id: string) => void
  deps: () => StructuredAgentSessionHostDeps
  now: () => number
  observeRows: () => StructuredAgentSessionHostDeps['observeCommittedRows']
}): StructuredAgentSessionConversations {
  const observeMove = createMoveNoteObserver(input.deps)
  return new StructuredAgentSessionConversations({
    agents: () => input.deps().agents,
    observe: (id, journal, rows) => {
      input.client().requestFailures.observe(id, journal, rows)
      input.client().turnCompletionFeed.replyEnds.noteCommit(id, rows)
      input.observeRows()?.(id, journal, rows)
      input.deps().sidecarPromptSuggestions?.observeCommit(id, journal, rows)
      observeMove(id, journal, rows)
      observeNativeChatPromptSubmissions(journal, rows)
      const delivery = input.delivery()
      if (delivery?.hasPendingOffAccount(id)) {
        if (commitSettledWork(rows)) {
          delivery.retryOffAccount(id)
        } else {
          delivery.noteOffAccountCommit(id)
        }
      }
      observeChatSwitch(id, journal, rows, () => input.deps().store.getRecord(id)?.provider)
    },
    forget: (id) => {
      input.client().requestFailures.forget(id)
      input.deps().sidecarPromptSuggestions?.forget(id)
      // A closed chat's undecided run is asked again at its next open.
      forgetProviderRelayRunVerdict(id)
      takeProviderRelayFrontRefused(id)
      input.delivery().closed(id)
    },
    deliver: (id, journal, { inputChanged, operational, asksQueue }) => {
      const client = input.client()
      client.subscribers.deliverFrames(id, journal, undefined, inputChanged)
      if (operational) {
        client.publishJournal(id, journal, true, asksQueue)
      }
      if (inputChanged) {
        input.delivery().afterCommit(id, journal)
      }
    },
    deliverSettleEdge: (id, journal) => input.delivery().afterSettleEdge(id, journal),
    logger: deferredStructuredAgentSessionLogger(() => input.deps().logger),
    onOpened: input.opened,
    workChanged: input.workChanged,
    now: input.now
  })
}

function commitSettledWork(commit: JournalWriterCommit | undefined): boolean {
  const items = commit?.publication?.items
  if (!items?.length) {
    return false
  }
  return items.some(({ body }) => {
    const turn = readAgentJournalTurn(body)
    if (turn) {
      return turn.state !== 'running'
    }
    return (
      (body.kind === 'approval' || body.kind === 'question') && body.resolution.state !== 'pending'
    )
  })
}
