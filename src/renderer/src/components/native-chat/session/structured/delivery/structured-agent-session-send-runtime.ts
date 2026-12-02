import type { AgentJournalCursor } from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionWriteNoticeParts,
  agentSessionWriteNotDoneParts
} from '../../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import type { AgentSessionWriteNoticePart } from '../../../../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import type { AgentSessionWriteFailure } from '../../../../../../../shared/agent-session/failures/agent-session-write-failure'
import { dispatchWasWithdrawn } from '../../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { agentSessionWriteNoticeText } from '../../../messages/notices/agent-session-write-notice-text'
import { getStructuredAgentSessionReadOwner } from '../read/structured-agent-session-read-owner'
import { nativeChatRewindReasonCopy } from '../../../messages/actions/native-chat-rewind-copy'
import { handBackStructuredAgentSessionMessage } from './structured-agent-session-message-hand-back'
import { browserAttachmentTokensInBody } from '@/lib/files/drop/browser-attachment-files'
import { nativeChatUnreadableAttachmentsNotice } from '../../../attachments/intake/native-chat-attachment-notices'
import {
  findStructuredAgentSessionPendingSend,
  publishStructuredAgentSessionSends,
  structuredAgentSessionSendsWatched,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'

export const STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS = 30_000

export type StructuredAgentSessionSendOutcome = 'recorded' | 'returned' | 'unconfirmed' | 'dropped'

type SendRuntime = {
  activity: ReturnType<ReturnType<typeof getStructuredAgentSessionReadOwner>['trackSend']>
  target: RuntimeClientTarget
  abort: AbortController
  deadline: ReturnType<typeof setTimeout>
  resolve: (outcome: StructuredAgentSessionSendOutcome) => void
}

export const runtimes = new Map<string, SendRuntime>()

export function finish(
  entry: StructuredAgentSessionPendingSend,
  outcome: StructuredAgentSessionSendOutcome,
  keep?: Partial<StructuredAgentSessionPendingSend>
): void {
  const runtime = runtimes.get(entry.clientMessageId)
  if (runtime) {
    runtime.activity.settle(false)
    clearTimeout(runtime.deadline)
    runtimes.delete(entry.clientMessageId)
    runtime.resolve(outcome)
  }
  updateStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId, keep ?? null)
}

function returnToComposer(
  entry: StructuredAgentSessionPendingSend,
  expiredUploadIds?: ReadonlySet<string>,
  unreadablePaths?: ReadonlySet<string>
): boolean {
  try {
    // False when the draft is back in memory but couldn't be journaled: the user is told it wasn't saved.
    return handBackStructuredAgentSessionMessage(
      entry.sessionId,
      entry.clientMessageId,
      entry.body,
      entry.imageConnectionIds,
      expiredUploadIds,
      unreadablePaths
    )
  } catch (error) {
    console.error('[native-chat-send] a message could not be put back in the composer', error)
    return false
  }
}

export function handBack(
  entry: StructuredAgentSessionPendingSend,
  notice: readonly AgentSessionWriteNoticePart[] | null,
  expiredUploadIds?: ReadonlySet<string>
): void {
  try {
    if (entry.callerKeepsText) {
      return
    }
    const parts: readonly AgentSessionWriteNoticePart[] | null = returnToComposer(
      entry,
      expiredUploadIds
    )
      ? notice
      : [...(notice ?? []), 'messageNotSaved']
    if (parts?.length) {
      publishStructuredAgentSessionSends(entry.sessionId, {
        notice: agentSessionWriteNoticeText(parts)
      })
    }
  } finally {
    // Bookkeeping never holds the chat: whatever the hand-back met, the send ends.
    finish(entry, 'returned')
  }
}

/** Browser attachments of `entry` this renderer can't read: never sent; given back marked, with one named notice. */
export function handBackUnreadable(
  entry: StructuredAgentSessionPendingSend,
  tokens: ReadonlySet<string>
): void {
  try {
    // As with any hand-back, a caller that keeps its text reports the refusal from the 'returned' outcome.
    if (entry.callerKeepsText) {
      return
    }
    const inBody = browserAttachmentTokensInBody(entry.body)
    const notice = nativeChatUnreadableAttachmentsNotice({
      images: inBody.images.filter((token) => tokens.has(token)),
      references: inBody.references.filter((token) => tokens.has(token))
    })
    const kept = returnToComposer(entry, undefined, tokens)
    publishStructuredAgentSessionSends(entry.sessionId, {
      notice: kept ? notice : `${notice} ${agentSessionWriteNoticeText(['messageNotSaved'])}`
    })
  } finally {
    finish(entry, 'returned')
  }
}

/** The last stop before the host: a body still carrying a browser token is given back, never sent. */
export function handBackIfBrowserTokens(entry: StructuredAgentSessionPendingSend): boolean {
  const leaked = browserAttachmentTokensInBody(entry.body)
  const tokens = new Set([...leaked.images, ...leaked.references])
  if (tokens.size > 0) {
    handBackUnreadable(entry, tokens)
  }
  return tokens.size > 0
}

export function retainUnconfirmed(entry: StructuredAgentSessionPendingSend): void {
  finish(entry, 'unconfirmed', { phase: 'unconfirmed' })
}

/** Settled by the host's answer, from the send's own reply or the journal, whichever comes first. */
export function settleRecorded(
  entry: StructuredAgentSessionPendingSend,
  submission: AgentJournalSubmission | null,
  from: 'reply' | 'journal',
  cursor?: AgentJournalCursor | null
): void {
  // Stop-withdrawn messages stay in host history; otherwise retain recorded echoes until rows catch up with replies.
  const keep =
    from === 'reply' &&
    !(submission && dispatchWasWithdrawn(submission)) &&
    structuredAgentSessionSendsWatched(entry.sessionId)
  finish(
    entry,
    'recorded',
    keep
      ? { phase: 'recorded', issued: true, ...(cursor ? { recordedCursor: cursor } : {}) }
      : undefined
  )
}

/** Unconfirmed rewind blocks sends until the host checks it again; use the rewind-specific refusal words. */
function refusedSendParts(failure: AgentSessionWriteFailure): AgentSessionWriteNoticePart[] {
  return failure.kind === 'refused' && failure.details?.reason === 'rewindUnconfirmed'
    ? [
        { text: nativeChatRewindReasonCopy('outcome-unknown') },
        ...agentSessionWriteNotDoneParts('composer-send')
      ]
    : agentSessionWriteNoticeParts(failure, 'composer-send')
}

/** Return a refused message, marking any image the host said expired. */
export function handBackRefused(
  entry: StructuredAgentSessionPendingSend,
  failure: AgentSessionWriteFailure
): void {
  const expired =
    failure.kind === 'refused' && failure.code === 'agent_session_operation_invalid'
      ? failure.details?.expiredAttachments
      : undefined
  handBack(
    entry,
    refusedSendParts(failure),
    expired && new Set(expired.map(({ uploadId }) => uploadId))
  )
}

function onDeadline(sessionId: string, clientMessageId: string): void {
  const entry = findStructuredAgentSessionPendingSend(sessionId, clientMessageId)
  if (!entry || entry.phase === 'recorded') {
    return
  }
  runtimes.get(clientMessageId)?.abort.abort()
  if (entry.issued) {
    retainUnconfirmed(entry)
  } else {
    handBack(entry, ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')])
  }
}

export type StructuredAgentSessionSent = {
  clientMessageId: string
  outcome: Promise<StructuredAgentSessionSendOutcome>
}

export function beginSend(
  entry: StructuredAgentSessionPendingSend,
  target: RuntimeClientTarget,
  budgetMs = STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS
): StructuredAgentSessionSent {
  const { clientMessageId, sessionId } = entry
  const owner = getStructuredAgentSessionReadOwner(sessionId, target)
  updateStructuredAgentSessionPendingSend(sessionId, clientMessageId, {
    afterSequence: owner.getSnapshot().state.cursor?.sequence
  })
  const outcome = new Promise<StructuredAgentSessionSendOutcome>((resolve) => {
    runtimes.set(clientMessageId, {
      activity: owner.trackSend(clientMessageId),
      target,
      abort: new AbortController(),
      deadline: setTimeout(() => onDeadline(sessionId, clientMessageId), budgetMs),
      resolve
    })
  })
  return { clientMessageId, outcome }
}
