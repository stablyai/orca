import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { RecipientQueueSummary } from '../../../../../../shared/orchestration/mailbox/recipient-queue-summary'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RecipientQueueStats } from '../../../../orchestration/db/messages/recipient-queue-stats'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageType } from '../../../../orchestration/db/orchestration-records'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { readStructuredMailAdmitFacts } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import type { SendRecipientWarning } from './recipient-routing'

export const RECIPIENT_QUEUE_DEPTH_WARNING_THRESHOLD = 5
export const RECIPIENT_HIGH_UNREAD_AGE_WARNING_SEC = 300

export type QueueTelemetryRuntime = Partial<Pick<OrcaRuntimeService, 'bots'>>

export function toRecipientQueueSummary(
  stats: RecipientQueueStats,
  turnRunning?: boolean
): RecipientQueueSummary {
  return {
    unreadCount: stats.unreadCount,
    highUnreadCount: stats.highUnreadCount,
    oldestUnreadAgeSec: stats.oldestUnreadAgeSec,
    ...(turnRunning !== undefined ? { turnRunning } : {})
  }
}

export function buildRecipientBacklogWarning(
  recipient: string,
  stats: RecipientQueueStats,
  turnRunning: boolean | undefined,
  options?: { botRecipient?: boolean }
): SendRecipientWarning | null {
  const highAgeStale =
    stats.oldestHighUnreadAgeSec !== null &&
    stats.oldestHighUnreadAgeSec >= RECIPIENT_HIGH_UNREAD_AGE_WARNING_SEC
  const queueBacklogged = stats.unreadCount >= RECIPIENT_QUEUE_DEPTH_WARNING_THRESHOLD
  if (turnRunning !== true && !queueBacklogged && !highAgeStale) {
    return null
  }
  const reasons: string[] = []
  if (turnRunning === true) {
    reasons.push('an active turn is running')
  }
  if (queueBacklogged) {
    reasons.push(
      stats.highUnreadCount > 0
        ? `${stats.unreadCount} unread messages (${stats.highUnreadCount} high/urgent)`
        : `${stats.unreadCount} unread messages`
    )
  }
  if (highAgeStale) {
    reasons.push(`oldest high/urgent unread is ${stats.oldestHighUnreadAgeSec}s old`)
  }
  const botHint = options?.botRecipient
    ? ' Consider targeting an idle chat with --chat <id> or starting a new one with --chat new.'
    : ''
  return {
    code: 'recipient_backlog_stale',
    recipient,
    message: `Queued behind ${recipient} backlog (${reasons.join('; ')}).${botHint}`
  }
}

export function readQueueStatsSafely(
  db: OrchestrationDb,
  mailbox: string
): RecipientQueueStats | undefined {
  try {
    return db.getRecipientQueueStats(mailbox)
  } catch (error) {
    console.warn('[orchestration] recipient queue stats read failed', mailbox, error)
    return undefined
  }
}

export function mailboxOfSentReceipt(sent: object): string | null {
  if (
    'message' in sent &&
    typeof sent.message === 'object' &&
    sent.message !== null &&
    'to_handle' in sent.message &&
    typeof sent.message.to_handle === 'string'
  ) {
    return sent.message.to_handle
  }
  return null
}

export function isBotSessionMailbox(runtime: QueueTelemetryRuntime, mailbox: string): boolean {
  const sessionId = parseOrcaSessionAddress(mailbox)
  if (!sessionId || !runtime.bots) {
    return false
  }
  return (
    runtime.bots.list().some((bot) => bot.chatSessionId === sessionId) ||
    botOfSession(runtime.bots, sessionId) !== null
  )
}

export function mergeSendWarnings<T extends object>(
  sent: T,
  extraWarnings: readonly SendRecipientWarning[]
): T & { warnings?: unknown[] } {
  if (extraWarnings.length === 0) {
    return sent
  }
  const prior = 'warnings' in sent && Array.isArray(sent.warnings) ? sent.warnings : []
  return { ...sent, warnings: [...prior, ...extraWarnings] }
}

export function withPointToPointRecipientQueue<T extends object>(
  receipt: T,
  db: OrchestrationDb,
  messageType: MessageType,
  takenByWaiter: boolean
): T | (T & { recipientQueue: RecipientQueueSummary }) {
  if (takenByWaiter || messageType === 'worker_done' || messageType === 'heartbeat') {
    return receipt
  }
  if ('lifecycle' in receipt && receipt.lifecycle !== undefined) {
    return receipt
  }
  const mailbox = mailboxOfSentReceipt(receipt)
  if (!mailbox) {
    return receipt
  }
  const stats = readQueueStatsSafely(db, mailbox)
  return stats ? { ...receipt, recipientQueue: toRecipientQueueSummary(stats) } : receipt
}

/** Attach non-blocking recipientQueue telemetry and backlog advisory warnings for bot sends. */
export async function withRecipientQueueTelemetry<T>(
  sent: T,
  db: OrchestrationDb,
  recipient: string,
  options?: { botRecipient?: boolean }
): Promise<T | (T & { recipientQueue?: RecipientQueueSummary; warnings?: unknown[] })> {
  if (typeof sent !== 'object' || sent === null) {
    return sent
  }
  let turnRunning: boolean | undefined
  try {
    const custody = structuredMailboxCustody(recipient, db)
    if (typeof custody === 'object') {
      const facts = await readStructuredMailAdmitFacts(custody.sessionId)
      if (facts?.attached && facts.turnRunning !== undefined) {
        turnRunning = facts.turnRunning
      }
    }
  } catch (error) {
    console.warn('[orchestration] structured turn state read failed', recipient, error)
  }
  const stats = readQueueStatsSafely(db, recipient)
  if (!stats) {
    return sent
  }
  const backlogWarning = buildRecipientBacklogWarning(recipient, stats, turnRunning, {
    botRecipient: options?.botRecipient ?? true
  })
  const withWarnings = backlogWarning ? mergeSendWarnings(sent, [backlogWarning]) : sent
  return { ...withWarnings, recipientQueue: toRecipientQueueSummary(stats, turnRunning) }
}

export async function enrichBotReceipt(receipt: unknown, db: OrchestrationDb): Promise<unknown> {
  if (typeof receipt !== 'object' || receipt === null || 'duplicate' in receipt) {
    return receipt
  }
  const targetMailbox = mailboxOfSentReceipt(receipt)
  if (!targetMailbox) {
    return receipt
  }
  return withRecipientQueueTelemetry(receipt, db, targetMailbox, { botRecipient: true })
}
