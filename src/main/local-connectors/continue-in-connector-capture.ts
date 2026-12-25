// Captures in-flight turn completions that finish while `openAnchorThread` is awaiting network I/O,
// enqueues their turn-scoped final reply into the durable local connector reply journal, and retains
// failed captures in a bounded-backoff retry queue (surviving seam disposal until recovered or unlinked).
import { JOURNAL_CONNECTOR_REPLY_PROSE_BYTES } from '../../shared/agent-session/journal/journal-connector-reply'
import { connectorReplyWords } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import { HOST_CLOCK } from '../external-conversations/external-conversation-host'
import { endedChatTurnRow } from '../external-conversations/external-conversation-turn-opener'
import {
  localReplyAccount,
  localTurnReplyDeliveryId
} from '../external-conversations/local-connector-replies'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { CapturedTurnCompletion } from './continue-in-connector-contract'
import { enqueueLocalFilledReply } from './disconnect-replies'

const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 30_000

let completionSubSeq = 0

type PendingCaptureRetry = {
  key: string
  externalId: string
  isStillLinked: () => boolean
  persist: () => Promise<boolean | void>
  onSaved?: () => void | Promise<void>
  signal: AbortSignal
  onAbort: () => void
}

const pendingRetries = new Map<string, PendingCaptureRetry>()
let retryTimer: { cancel: () => void } | null = null
let retryAttempt = 0
let flushTail: Promise<void> = Promise.resolve()

function clearRetryTimer(): void {
  retryTimer?.cancel()
  retryTimer = null
}

function hasActiveRetry(): boolean {
  for (const entry of pendingRetries.values()) {
    if (!entry.signal.aborted) {
      return true
    }
  }
  return false
}

function removePendingRetry(key: string): void {
  const entry = pendingRetries.get(key)
  if (!entry) {
    return
  }
  entry.signal.removeEventListener('abort', entry.onAbort)
  pendingRetries.delete(key)
  if (!hasActiveRetry()) {
    clearRetryTimer()
    retryAttempt = 0
  }
}

function attachAbortListener(entry: PendingCaptureRetry, signal: AbortSignal): void {
  entry.signal.removeEventListener('abort', entry.onAbort)
  entry.signal = signal
  if (!signal.aborted) {
    signal.addEventListener('abort', entry.onAbort, { once: true })
  }
}

function scheduleRetry(): void {
  if (retryTimer || !hasActiveRetry()) {
    return
  }
  const delayMs = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retryAttempt)
  retryAttempt += 1
  retryTimer = HOST_CLOCK.setTimer(() => {
    retryTimer = null
    void flushCapturedTurnRetries()
  }, delayMs)
}

export function enqueueCapturedTurnRetry(input: {
  link: ExternalConversationLink
  completion: CapturedTurnCompletion
  isStillLinked: () => boolean
  persist: () => Promise<boolean | void>
  onSaved?: () => void | Promise<void>
  signal: AbortSignal
}): void {
  if (!input.isStillLinked()) {
    return
  }
  const key = `${input.link.externalId}\0${input.completion.turnId}`
  if (pendingRetries.has(key)) {
    return
  }
  const onAbort = (): void => {
    // Pause background timer when no live seam owns pending retries, but retain unsaved work for recovery on restart.
    if (!hasActiveRetry()) {
      clearRetryTimer()
      retryAttempt = 0
    }
  }
  const entry: PendingCaptureRetry = {
    key,
    externalId: input.link.externalId,
    isStillLinked: input.isStillLinked,
    persist: input.persist,
    onSaved: input.onSaved,
    signal: input.signal,
    onAbort
  }
  if (!input.signal.aborted) {
    input.signal.addEventListener('abort', onAbort, { once: true })
  }
  pendingRetries.set(key, entry)
  scheduleRetry()
}

export function flushCapturedTurnRetries(
  externalId?: string,
  activeSignal?: AbortSignal
): Promise<void> {
  if (activeSignal && !activeSignal.aborted) {
    for (const entry of pendingRetries.values()) {
      if ((externalId === undefined || entry.externalId === externalId) && entry.signal.aborted) {
        attachAbortListener(entry, activeSignal)
      }
    }
  }
  const hasTargets =
    externalId === undefined
      ? hasActiveRetry()
      : [...pendingRetries.values()].some(
          (entry) => entry.externalId === externalId && !entry.signal.aborted
        )
  if (!hasTargets) {
    return Promise.resolve()
  }
  clearRetryTimer()
  const run = flushTail.catch(() => undefined).then(() => drainPendingRetries(externalId))
  flushTail = run
  return run
}

async function drainPendingRetries(externalId?: string): Promise<void> {
  const targets = [...pendingRetries.values()].filter(
    (entry) => externalId === undefined || entry.externalId === externalId
  )
  for (const entry of targets) {
    if (!entry.isStillLinked()) {
      removePendingRetry(entry.key)
      continue
    }
    if (entry.signal.aborted) {
      continue
    }
    let settled = false
    try {
      settled = (await entry.persist()) !== false
    } catch (error) {
      console.warn('[continue-in-connector] captured turn reply retry failed; will retry', error)
    }
    if (!settled) {
      continue
    }
    removePendingRetry(entry.key)
    retryAttempt = 0
    try {
      await entry.onSaved?.()
    } catch (error) {
      console.warn('[continue-in-connector] afterLinked wake after retry failed', error)
    }
  }
  if (hasActiveRetry()) {
    scheduleRetry()
  }
}

export function watchSessionTurnCompletion(
  sessionIds: readonly string[],
  onCompleted: (completion: CapturedTurnCompletion) => void
): () => void {
  const chatHost = getStructuredAgentSessionHost()
  if (!chatHost?.subscribeTurnCompletions) {
    return () => {}
  }
  const watched = new Set(sessionIds)
  return chatHost.subscribeTurnCompletions({
    id: `continue-in-connector-${++completionSubSeq}`,
    includeHeld: true,
    emit: (event) => {
      if (event.type !== 'completion' || !watched.has(event.completion.sessionId)) {
        return
      }
      onCompleted({
        sessionId: event.completion.sessionId,
        turnId: event.completion.turnId,
        completedAt: event.completion.completedAt
      })
    }
  })
}

/** Reads only the completed turn's own rows and persists its reply; throws or returns false when retry is needed. */
export async function enqueueCapturedSessionTurnReply(
  link: ExternalConversationLink,
  completion: CapturedTurnCompletion,
  isStillLinked?: () => boolean
): Promise<boolean> {
  const account = localReplyAccount(link)
  if (!account) {
    return true
  }
  const chatHost = getStructuredAgentSessionHost()
  const journal = chatHost?.deps.store.connectorReplies?.()
  if (!chatHost || !journal) {
    return false
  }
  if (journal.readOnly) {
    return true
  }
  const reads = await chatHost.journalReads(completion.sessionId)
  if (!reads) {
    return false
  }
  // Bound the read start to this turn (`withoutTurnAhead: true`) and filter to `turnRow.itemId` below
  // so neither earlier nor later turns can bleed into the captured reply.
  const win = await reads.operationWindow({
    turnIds: [completion.turnId],
    itemIds: [completion.turnId],
    anchorsOnly: true,
    withoutTurnAhead: true,
    withoutToolOutput: true
  })
  // Re-check link liveness synchronously after async journal reads before writing to the durable outbox.
  if (isStillLinked && !isStillLinked()) {
    return true
  }
  const items = win.snapshot.items
  const turnRow = endedChatTurnRow(items, completion.turnId)
  if (!turnRow) {
    return false
  }
  const turnStartedAt = readAgentJournalTurn(turnRow.body)?.startedAt ?? null
  const { prose: rawProse, botProse } = structuredAgentSessionTurnReply(items, turnRow.itemId)
  const candidate = (link.bot ? botProse : rawProse).trim()
  const prose = candidate ? connectorReplyWords(candidate, { bot: Boolean(link.bot) }) : null
  if (!prose) {
    return true
  }
  return enqueueLocalFilledReply(journal, {
    account,
    deliveryId: localTurnReplyDeliveryId(
      link.externalId,
      turnStartedAt,
      completion.completedAt,
      prose
    ),
    conversation: { source: link.source, externalId: link.externalId },
    sessionId: completion.sessionId,
    prose: capAnswer(prose, JOURNAL_CONNECTOR_REPLY_PROSE_BYTES),
    filledAt: completion.completedAt,
    ...(turnStartedAt !== null ? { turnStartedAt } : {})
  })
}
