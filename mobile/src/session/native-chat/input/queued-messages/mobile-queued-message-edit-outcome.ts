import type { AgentSessionQueuedMessageUpdateResult } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { agentSessionSendBodyFingerprint } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  MobileQueuedEditAttempt,
  MobileQueuedEditDraft
} from './mobile-queued-message-edit-draft'
import type { StructuredAgentSessionMutationResult } from '../../agent-session/mobile-structured-agent-session-rpc'
import { readMobileNativeChatDraftInputs } from '../../composer/drafts/mobile-native-chat-draft-inputs'
import { mobileQueuedEditValueKey } from './mobile-queued-message-edit-value'

type Outcome = 'close' | 'rebase' | 'gone' | 'changed' | 'refused' | 'stay'
type UpdateResult = StructuredAgentSessionMutationResult<AgentSessionQueuedMessageUpdateResult>

/** Settles an edit from the host's reply, if any, together with what the host last published. */
export function settleMobileQueuedEdit(
  edit: MobileQueuedEditDraft,
  attempt = edit.attempt,
  result?: UpdateResult
): Outcome {
  if (edit.closed || edit.attempt !== attempt) {
    return 'stay'
  }
  const lost = lostLeaseOutcome(edit)
  const { messages, submissions } = edit.published
  const message = messages?.find((entry) => entry.messageId === edit.messageId)
  const available = edit.published.cards.some((entry) => entry.messageId === edit.messageId)
  const sent = Boolean(
    attempt &&
    submissions.some(
      (entry) =>
        entry.queuedMessageId === edit.messageId && entry.payloadFingerprint === attempt.fingerprint
    )
  )
  const closingOrGone = edit.pendingClose || (messages !== null && (!message || !available))
  let saved = Boolean(
    attempt &&
    ((message &&
      agentSessionSendBodyFingerprint(edit.sessionId, message.body) === attempt.fingerprint) ||
      sent)
  )
  const reply = result && readReply(result)
  if (reply?.kind === 'gone' || reply?.kind === 'changed') {
    edit.attempt = undefined
    return reply.kind
  }
  if (reply?.kind === 'refused') {
    edit.attempt = undefined
    return lost ?? (closingOrGone ? 'gone' : 'refused')
  }
  if (reply?.kind === 'updated') {
    saved = reply.fingerprint === attempt?.fingerprint
  }
  if (attempt && (reply?.kind === 'unknown' || (reply?.kind === 'updated' && !saved))) {
    attempt.phase = 'unknown'
    edit.uncertain ||= attempt.fingerprint !== attempt.expected
  }
  if (attempt && saved) {
    return settleSavedAttempt(edit, attempt, { lost, closingOrGone, sent })
  }
  if (lost) {
    return lost
  }
  if (closingOrGone) {
    return 'gone'
  }
  const changedElsewhere =
    !result &&
    message &&
    agentSessionSendBodyFingerprint(edit.sessionId, message.body) !== edit.fingerprint
  return changedElsewhere ? 'changed' : 'stay'
}

/** Ignores a loss reported for an earlier lease or an earlier text. */
function lostLeaseOutcome(edit: MobileQueuedEditDraft): 'changed' | 'gone' | undefined {
  const loss = edit.leaseLoss
  if (loss?.lease !== edit.lease || loss.expected !== edit.fingerprint) {
    return undefined
  }
  return loss.status === 'changed' ? 'changed' : 'gone'
}

type Reply =
  | { kind: 'updated'; fingerprint: string }
  | { kind: 'gone' | 'changed' | 'refused' | 'unknown' }

function readReply(result: UpdateResult): Reply {
  if (result.status === 'rejected') {
    return { kind: 'refused' }
  }
  if (result.status === 'unknown') {
    return { kind: 'unknown' }
  }
  switch (result.value.status) {
    case 'gone':
    case 'changed':
      return { kind: result.value.status }
    case 'updated':
    case 'unchanged':
      return { kind: 'updated', fingerprint: result.value.fingerprint }
    case 'not-editable':
    default: // A newer host may send a status this app does not know.
      return { kind: 'refused' }
  }
}

function settleSavedAttempt(
  edit: MobileQueuedEditDraft,
  attempt: MobileQueuedEditAttempt,
  {
    lost,
    closingOrGone,
    sent
  }: { lost: 'changed' | 'gone' | undefined; closingOrGone: boolean; sent: boolean }
): Outcome {
  // An earlier save with another text may still land, so a save back to the old text proves nothing.
  if (edit.uncertain && attempt.fingerprint === edit.fingerprint) {
    attempt.phase = 'unknown'
    return lost ?? (edit.pendingClose || sent ? 'gone' : 'stay')
  }
  const editedSince =
    mobileQueuedEditValueKey(edit.text, readMobileNativeChatDraftInputs(edit.scopeKey)) !==
    attempt.key
  adoptAttempt(edit, attempt)
  if (!editedSince) {
    return 'close'
  }
  if (closingOrGone || sent || lost === 'gone') {
    return 'gone'
  }
  return lost === 'changed' && attempt.fingerprint === attempt.expected ? 'changed' : 'rebase'
}

function adoptAttempt(edit: MobileQueuedEditDraft, attempt: MobileQueuedEditAttempt): void {
  const blocks = attempt.body.blocks.filter((block) => block.type === 'image-ref')
  edit.kept = attempt.inputs.images.flatMap((image, index) =>
    blocks[index] ? [{ image, block: blocks[index] }] : []
  )
  edit.body = attempt.body
  edit.baseKey = attempt.key
  edit.fingerprint = attempt.fingerprint
  edit.uncertain = false
  edit.attempt = undefined
}
