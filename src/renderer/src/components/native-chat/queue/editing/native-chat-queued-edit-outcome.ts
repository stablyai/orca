import type { AgentSessionQueuedMessageUpdateResult } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionWriteOutcome } from '../../session/structured/writes/use-structured-agent-session-mutate'
import type {
  NativeChatQueuedEditSession,
  NativeChatQueuedEditAttempt
} from './native-chat-queued-edit-session'
import { queuedEditStanding } from '#shared/native-chat/input/queued-messages/queued-message-edit'
import { nativeChatQueuedEditValueKey } from './native-chat-queued-edit-value'

type Outcome = 'close' | 'rebase' | 'gone' | 'changed' | 'refused' | 'stay'

type LeaseLossStatus = NonNullable<NativeChatQueuedEditSession['leaseLoss']>['status']
type Reply = StructuredAgentSessionWriteOutcome<AgentSessionQueuedMessageUpdateResult>
type Standing = ReturnType<typeof queuedEditStanding>

/** What the host's answer says about the text of this attempt; `none` when only a publication came. */
type ReplyMeaning = 'none' | 'saved' | 'other-text' | 'unconfirmed' | 'gone' | 'changed' | 'refused'

function readReply(
  result: Reply | undefined,
  attempt: NativeChatQueuedEditAttempt | undefined
): ReplyMeaning {
  if (!result) {
    return 'none'
  }
  if (result.kind === 'dropped') {
    return 'refused'
  }
  if (result.kind !== 'done') {
    return result.failure.kind === 'unconfirmed' ? 'unconfirmed' : 'refused'
  }
  const { status } = result.value
  if (status === 'gone' || status === 'changed') {
    return status
  }
  if (status !== 'updated' && status !== 'unchanged') {
    return 'refused'
  }
  return result.value.fingerprint === attempt?.fingerprint ? 'saved' : 'other-text'
}

/** Replies and publications settle only the current immutable attempt. */
export function settleNativeChatQueuedEdit(
  edit: NativeChatQueuedEditSession,
  attempt = edit.attempt,
  result?: Reply
): Outcome {
  if (edit.closed || edit.attempt !== attempt) {
    return 'stay'
  }
  const loss =
    edit.leaseLoss?.lease === edit.lease && edit.leaseLoss.expected === edit.baseFingerprint
      ? edit.leaseLoss.status
      : undefined
  const lost = loss === 'changed' ? 'changed' : loss ? 'gone' : undefined
  const standing = queuedEditStanding(
    edit.view,
    edit.sessionId,
    edit.messageId,
    attempt?.fingerprint ?? null
  )
  const reply = readReply(result, attempt)
  if (reply === 'gone' || reply === 'changed') {
    edit.attempt = undefined
    return reply
  }
  if (reply === 'refused') {
    edit.attempt = undefined
    return lost ?? (edit.pendingClose || standing === 'gone' ? 'gone' : 'refused')
  }
  if (attempt && (reply === 'other-text' || reply === 'unconfirmed')) {
    attempt.phase = 'unknown'
    edit.uncertain ||= attempt.fingerprint !== attempt.expected
  }
  const seenInQueue = standing === 'holds' || standing === 'sent'
  if (attempt && (reply === 'saved' || (reply !== 'other-text' && seenInQueue))) {
    return settleSavedAttempt(edit, attempt, standing, loss)
  }
  if (lost) {
    return lost
  }
  if (standing === 'gone' || edit.pendingClose) {
    return 'gone'
  }
  return reply === 'none' && queuedTextDiffersFromBase(edit) ? 'changed' : 'stay'
}

function settleSavedAttempt(
  edit: NativeChatQueuedEditSession,
  attempt: NativeChatQueuedEditAttempt,
  standing: Standing,
  loss: LeaseLossStatus | undefined
): Outcome {
  // An unchanged observation cannot exclude an older divergent CAS write from the same base.
  if (edit.uncertain && attempt.fingerprint === edit.baseFingerprint) {
    attempt.phase = 'unknown'
    if (loss) {
      return loss === 'changed' ? 'changed' : 'gone'
    }
    return edit.pendingClose || standing === 'sent' ? 'gone' : 'stay'
  }
  const editorHoldsSavedText = nativeChatQueuedEditValueKey(edit.scopeKey) === attempt.key
  rebaseNativeChatQueuedEdit(edit, attempt)
  if (editorHoldsSavedText) {
    return 'close'
  }
  if (edit.pendingClose || standing === 'sent' || standing === 'gone') {
    return 'gone'
  }
  if (loss === 'gone' || loss === 'not-editable') {
    return 'gone'
  }
  return loss === 'changed' && attempt.fingerprint === attempt.expected ? 'changed' : 'rebase'
}

function queuedTextDiffersFromBase(edit: NativeChatQueuedEditSession): boolean {
  const listed = edit.view.messages?.find((entry) => entry.messageId === edit.messageId)
  return (
    listed !== undefined &&
    agentSessionSendBodyFingerprint(edit.sessionId, listed.body) !== edit.baseFingerprint
  )
}

function rebaseNativeChatQueuedEdit(
  edit: NativeChatQueuedEditSession,
  attempt: NativeChatQueuedEditAttempt
): void {
  const blocks = attempt.body.blocks.filter((block) => block.type === 'image-ref')
  edit.kept = attempt.draft.images.flatMap((image, index) =>
    blocks[index] ? [{ id: image.id, image, block: blocks[index] }] : []
  )
  edit.baseKey = attempt.key
  edit.initial = attempt.draft
  edit.body = attempt.body
  edit.baseFingerprint = attempt.fingerprint
  edit.uncertain = false
  edit.attempt = undefined
}
