// Captures in-flight turn completions that finish while `openAnchorThread` is awaiting network I/O,
// enqueues their turn-scoped final reply into the durable local connector reply journal, and retains
// failed captures in a bounded-backoff retry queue until persistence succeeds.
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
  persist: () => Promise<boolean | void>
  onSaved?: () => void | Promise<void>
  signal: AbortSignal
  onAbort: () => void
}

const pendingRetries = new Map<string, PendingCaptureRetry>()
let retryTimer: { cancel: () => void } | null = null
let retryAttempt = 0
let flushing: Promise<void> | null = null
let flushAgain = false

function clearRetryTimer(): void {
  retryTimer?.cancel()
  retryTimer = null
}

function removePendingRetry(key: string): void {
  const entry = pendingRetries.get(key)
  if (!entry) {
    return
  }
  entry.signal.removeEventListener('abort', entry.onAbort)
  pendingRetries.delete(key)
  if (pendingRetries.size === 0) {
    clearRetryTimer()
    retryAttempt = 0
  }
}

function scheduleRetry(): void {
  if (retryTimer || pendingRetries.size === 0) {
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
  persist: () => Promise<boolean | void>
  onSaved?: () => void | Promise<void>
  signal: AbortSignal
}): void {
  if (input.signal.aborted) {
    return
  }
  const key = `${input.link.externalId}\0${input.completion.turnId}`
  if (pendingRetries.has(key)) {
    return
  }
  const onAbort = (): void => {
    removePendingRetry(key)
  }
  input.signal.addEventListener('abort', onAbort, { once: true })
  pendingRetries.set(key, {
    key,
    externalId: input.link.externalId,
    persist: input.persist,
    onSaved: input.onSaved,
    signal: input.signal,
    onAbort
  })
  scheduleRetry()
}

export function flushCapturedTurnRetries(externalId?: string): Promise<void> {
  if (pendingRetries.size === 0) {
    return Promise.resolve()
  }
  if (flushing) {
    flushAgain = true
    return flushing
  }
  clearRetryTimer()
  const run = drainPendingRetries(externalId).finally(() => {
    if (flushing === run) {
      flushing = null
    }
    if (flushAgain && !retryTimer && pendingRetries.size > 0) {
      flushAgain = false
      return flushCapturedTurnRetries()
    }
    return undefined
  })
  flushing = run
  return run
}

async function drainPendingRetries(externalId?: string): Promise<void> {
  const targets = [...pendingRetries.values()].filter(
    (entry) => externalId === undefined || entry.externalId === externalId
  )
  let anyFailed = false
  for (const entry of targets) {
    if (entry.signal.aborted) {
      removePendingRetry(entry.key)
      continue
    }
    let settled = false
    try {
      settled = (await entry.persist()) !== false
    } catch (error) {
      console.warn('[continue-in-connector] captured turn reply retry failed; will retry', error)
    }
    if (!settled) {
      anyFailed = true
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
  if (anyFailed || pendingRetries.size > 0) {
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
  completion: CapturedTurnCompletion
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
