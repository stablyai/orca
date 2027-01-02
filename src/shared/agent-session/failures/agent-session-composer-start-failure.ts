// A failed start describes the agent now, not the conversation: the composer says it until the
// agent runs again, so its journal row is never drawn in the transcript.

import { isAgentSessionContextClear } from '../conversation-context/agent-session-context-clear'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../lifecycle/records/agent-session-turn-record'
import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from './agent-session-failure'
import { ownCliTooOld } from './agent-session-model-failure-words'
import { isAgentSessionSetupFailureKind } from './agent-session-visible-failures'
import { isStructuredAgentSessionStartFailureRow } from './structured-agent-session-start-failure-row-key'

/** Setup failures keep their rows: those offer the sign-in, install or update that fixes them. */
function composerSaysStartFailure(itemId: string, failure: unknown): boolean {
  if (!isStructuredAgentSessionStartFailureRow(itemId)) {
    return false
  }
  const fact = readWholeAgentSessionFailureFact(failure)
  return !isAgentSessionSetupFailureKind(fact?.kind) && ownCliTooOld(fact) === null
}

/** Whether the composer, not the transcript, shows this row. */
export function isComposerStartFailureMessage(message: NativeChatMessage): boolean {
  const [block] = message.blocks
  return (
    message.role === 'system' &&
    block?.type === 'text' &&
    composerSaysStartFailure(message.id, block.failure)
  )
}

export function withoutComposerStartFailures<Messages extends readonly NativeChatMessage[]>(
  messages: Messages
): Messages | NativeChatMessage[] {
  return messages.some(isComposerStartFailureMessage)
    ? messages.filter((message) => !isComposerStartFailureMessage(message))
    : messages
}

/** What the composer says or said about failed starts, so a message one refused needs no reason of its own. */
export function agentSessionComposerStartFailureFacts(
  items: readonly AgentJournalRenderItem[]
): AgentSessionFailureFact[] {
  return items.flatMap(({ itemId, body }) => {
    const fact =
      body.kind === 'status' && composerSaysStartFailure(itemId, body.failure)
        ? readWholeAgentSessionFailureFact(body.failure)
        : undefined
    return fact ? [fact] : []
  })
}

/** The start failure still standing: nothing ran, was sent on or was cleared since. */
export function agentSessionComposerStartFailureId(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!
    const { body, itemId } = item
    if (body.kind === 'status' && isStructuredAgentSessionStartFailureRow(itemId)) {
      return composerSaysStartFailure(itemId, body.failure) ? itemId : null
    }
    if (isAgentSessionContextClear(body)) {
      return null
    }
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    const sent = body.kind === 'message' && body.role === 'user'
    if (readAgentJournalTurn(body) || (sent && !wasRejected(itemId, submissions))) {
      return null
    }
  }
  return null
}

function wasRejected(itemId: string, submissions: readonly AgentJournalSubmission[]): boolean {
  return submissions.some(
    (submission) =>
      submission.dispatchState === 'rejected' &&
      agentJournalSubmissionKey(submission.clientMessageId) === itemId
  )
}
