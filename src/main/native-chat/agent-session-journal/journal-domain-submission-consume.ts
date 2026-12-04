import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type Database from '../../sqlite/sync-database'
import { journalMailSenderKey, type JournalMailCustody } from './journal-writer-host-facts'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { QueuedMessageOwed } from './queued-messages/queued-message-consume-error'
import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalWriterOperation } from './journal-writer-command'
import type {
  JournalDomainSubmissionFacts,
  JournalDomainSubmissionTarget
} from './journal-domain-submission-records'
import {
  journalDomainQueueRow,
  journalDomainQueueSelectSql,
  readJournalDomainQueueCandidate,
  readJournalDomainQueueRow,
  type JournalDomainQueueRow
} from './journal-domain-queue-rows'
import { journalWaitingCardsCoverage } from './database/journal-waiting-cards-index'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { readJournalDomainQueueFailure } from './journal-domain-queue-failures'
import { readJournalDomainQueuePauseContext } from './journal-domain-queue-pauses'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlTurnUsageLimit } from './journal-sql-status-cuts'
import {
  createQueuePauseContext,
  queuePauseHoldingInContext,
  type QueuePauseContext
} from './queued-messages/queued-message-pause'
import { assertQueuedCardConsumable } from './queued-messages/journal-queue-mail-eligibility'
import { QueuedMessageNotOwedError } from './queued-messages/queued-message-consume-error'
import type { QueuedMessageRow } from './queued-messages/queued-message-table'

type Submission = Extract<JournalWriterOperation, { kind: 'submission' }>

type JournalDomainQueueSelection = {
  reopenFloor: AgentJournalCursor | null
  /** Wall-clock milliseconds that decide which persisted edit holds are live. */
  now: number
  steer: boolean
  /** Manual sends pass edit holds; automatic delivery waits behind them. */
  automatic: boolean
  mail?: JournalMailCustody
  /** Only other agents' mail may join a turn that has not taken in earlier mail yet. */
  mailOnly?: boolean
  /** False keeps mail out of a running turn, as for a person's card queued without steering. */
  mailJoinsTurn?: boolean
  /** Caller already verified this failed turn is not a usage limit, skipping legacy turn-row scans. */
  knownNonUsageLimitTurnItemId?: string
  /** Skip returned cards via journal_queue_waiting when the caller checks live edit holds separately. */
  waitingOnly?: boolean
  /** Resume a waitingOnly prefix scan strictly after an already-checked cursor. */
  afterCursor?: { position: number; messageId: string }
  /** Upper bound when scanning a partially backfilled upgraded-v2 journal_waiting_cards prefix. */
  throughCursor?: { position: number; messageId: string }
}

type JournalDomainQueueResult<C> =
  | { kind: 'selected'; card: C | null; owed?: QueuedMessageOwed; editHeld?: boolean }
  | { kind: 'needs-custody'; source: AgentMessageSource }

export type JournalDomainQueuePick = JournalDomainQueueResult<QueuedMessageRow>
export type JournalDomainQueueSummaryPick = JournalDomainQueueResult<{
  position: number
  messageId: string
}>

/** Current ordered cards and exact edit holds are selected on one snapshot, a bounded page at a time. */
export function nextJournalDomainQueueCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  selection: JournalDomainQueueSelection & { waitingOnly: true },
  pauseHead?: SqliteRow
): JournalDomainQueueSummaryPick
export function nextJournalDomainQueueCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  selection: JournalDomainQueueSelection & { waitingOnly?: false },
  pauseHead?: SqliteRow
): JournalDomainQueuePick
export function nextJournalDomainQueueCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  selection: JournalDomainQueueSelection,
  pauseHead?: SqliteRow
): JournalDomainQueuePick | JournalDomainQueueSummaryPick
export function nextJournalDomainQueueCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  selection: JournalDomainQueueSelection,
  pauseHead?: SqliteRow
): JournalDomainQueuePick | JournalDomainQueueSummaryPick {
  const { steer, automatic } = selection
  const useWaitingTable =
    Boolean(selection.waitingOnly) &&
    (selection.throughCursor !== undefined ||
      journalWaitingCardsCoverage(db, target.sessionId, target.epoch).kind === 'full')
  let after: { position: number; messageId: string } | undefined = selection.afterCursor
  let page = 0
  let pastUnavailableMail = false
  let sawEditHeld = false
  let cachedFailure: { failedAt: number; turnItemId: string | null } | undefined
  let cachedUsageLimit: { turnItemId: string; value: boolean } | undefined
  const resolveCachedUsageLimit = (turnItemId: string): boolean => {
    if (turnItemId === selection.knownNonUsageLimitTurnItemId) {
      return false
    }
    if (cachedUsageLimit?.turnItemId !== turnItemId) {
      const ctx = new JournalSqlStatusContext(
        new JournalSqlScope(db, target.sessionId, target.epoch)
      )
      cachedUsageLimit = {
        turnItemId,
        value: readJournalSqlTurnUsageLimit(ctx, turnItemId) !== null
      }
    }
    return cachedUsageLimit.value
  }
  let onlyMailRows = false
  if (useWaitingTable && (cachedFailure = readJournalDomainQueueFailure(db, target)).failedAt > 0) {
    const failedPause = readJournalDomainQueuePauseContext(db, target, selection.reopenFloor, [], {
      ...(pauseHead ? { head: pauseHead } : {}),
      clearMembers: new Set(),
      failure: cachedFailure,
      resolveUsageLimit: resolveCachedUsageLimit
    }).pauses.find((pause) => pause.reason === 'failed')
    if (failedPause) {
      if (!failedPause.mailRuns) {
        return { kind: 'selected', card: null }
      }
      onlyMailRows = true
    }
  }
  const fromClause = useWaitingTable
    ? `FROM journal_waiting_cards AS w${onlyMailRows ? ' INDEXED BY journal_waiting_cards_mail' : ''}
      JOIN journal_queue_cards AS card
        ON card.session_id=w.session_id AND card.epoch=w.epoch AND card.message_id=w.message_id`
    : 'FROM journal_queue_cards AS card'
  const selectCardSql = journalDomainQueueSelectSql(
    Boolean(selection.waitingOnly),
    Boolean(pauseHead),
    fromClause
  )
  for (;;) {
    // Probe 1 waiting card first so early-exit vetoes read 1 row; expand to 64 on held prefixes.
    const batchLimit = selection.waitingOnly && page === 0 && !selection.afterCursor ? 1 : 64
    page += 1
    const through = useWaitingTable ? selection.throughCursor : undefined
    const querySql = useWaitingTable
      ? `${selectCardSql}
      WHERE w.session_id=? AND w.epoch=? AND w.held=0${onlyMailRows ? ' AND w.mail=1' : ''}
        ${after ? 'AND (w.position,w.message_id)>(?,?)' : ''}
        ${through ? 'AND (w.position,w.message_id)<=(?,?)' : ''}
        AND card.state='waiting'
      ORDER BY w.position,w.message_id LIMIT ${batchLimit}`
      : `${selectCardSql}
      WHERE card.session_id=? AND card.epoch=?
        AND card.state IN ('waiting','returned')${selection.waitingOnly ? " AND card.state='waiting'" : ''}
        ${after ? 'AND (card.position,card.message_id)>(?,?)' : ''}
      ORDER BY card.position,card.message_id LIMIT ${batchLimit}`
    const rows = db
      .prepare(querySql)
      .all(
        selection.now,
        target.sessionId,
        target.epoch,
        ...(after ? [after.position, after.messageId] : []),
        ...(through ? [through.position, through.messageId] : [])
      )
    if (rows.length === 0) {
      return { kind: 'selected', card: null }
    }
    let context: QueuePauseContext | undefined
    let contextHasUsageLimit = false
    let pageFailedTurnId: string | null = null
    for (const row of rows) {
      if (row.edit_held) {
        if (automatic) {
          return { kind: 'selected', card: null }
        }
        sawEditHeld = true
      }
      if (row.state !== 'waiting') {
        after = { position: Number(row.position), messageId: String(row.message_id) }
        continue
      }
      const fullCard = selection.waitingOnly
        ? null
        : readJournalDomainQueueRow(target.sessionId, row, { skipFingerprint: true }).card
      const candidate = fullCard === null ? readJournalDomainQueueCandidate(row) : null
      const card = fullCard ?? candidate!
      after = { position: card.position, messageId: card.messageId }
      if (card.holdReason !== null) {
        continue
      }
      const mail = orchestrationMailNotice(card.body.from)
      if (!context) {
        contextHasUsageLimit = Boolean(mail)
        cachedFailure ??= readJournalDomainQueueFailure(db, target)
        context = readJournalDomainQueuePauseContext(
          db,
          target,
          selection.reopenFloor,
          rows.map((r) => String(r.message_id)),
          {
            ...(pauseHead
              ? {
                  head: pauseHead,
                  clearMembers: new Set(
                    rows.filter((r) => r.clear_member).map((r) => String(r.message_id))
                  )
                }
              : {}),
            failure: cachedFailure,
            onFailedTurnItemId: (turnId) => {
              pageFailedTurnId = turnId
            },
            resolveUsageLimit: mail ? resolveCachedUsageLimit : () => undefined
          }
        )
      } else if (mail && !contextHasUsageLimit) {
        // Reuse the page's already-read pause state instead of re-querying SQLite on mixed person+mail pages.
        contextHasUsageLimit = true
        if (pageFailedTurnId !== null) {
          context = createQueuePauseContext(
            { ...context, failedAtUsageLimit: resolveCachedUsageLimit(pageFailedTurnId) },
            context.clearMembers
          )
        }
      }
      if (queuePauseHoldingInContext(context, card)) {
        continue
      }
      const joins = card.deliveryMode === 'steer' || (mail && selection.mailJoinsTurn !== false)
      const hasCommand = fullCard !== null ? Boolean(fullCard.body.command) : candidate!.hasCommand
      if (steer && (hasCommand || !joins)) {
        continue
      }
      if (selection.mailOnly && !mail) {
        // A person's card that could go now holds every later card until earlier mail is taken in.
        return { kind: 'selected', card: null }
      }
      if (pastUnavailableMail && mail) {
        continue
      }
      let owed: QueuedMessageOwed | undefined
      if (mail && card.body.from) {
        owed = selection.mail?.find(
          ([sender]) => sender === journalMailSenderKey(card.body.from!)
        )?.[1]
        if (owed === undefined) {
          return { kind: 'needs-custody', source: card.body.from }
        }
        if (owed === 'unavailable') {
          pastUnavailableMail = true
          continue
        }
      }
      const meta = { owed, ...(sawEditHeld ? { editHeld: true } : {}) }
      return fullCard
        ? {
            kind: 'selected',
            card: {
              ...fullCard,
              fingerprint: agentSessionSendBodyFingerprint(target.sessionId, fullCard.body)
            },
            ...meta
          }
        : {
            kind: 'selected',
            card: { position: card.position, messageId: card.messageId },
            ...meta
          }
    }
    if (rows.length < batchLimit) {
      return { kind: 'selected', card: null }
    }
  }
}

export function selectJournalDomainSubmissionCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  operation: Submission,
  facts: JournalDomainSubmissionFacts,
  _savedAt: number
): JournalDomainQueueRow | null {
  const { consume, input } = operation
  if (!consume) {
    return null
  }
  if ((input.queuedMessageId ?? consume.messageId) !== consume.messageId) {
    throw new Error(`submission ${input.clientMessageId} names a draft it does not consume`)
  }
  const current = journalDomainQueueRow(db, target, consume.messageId)
  assertQueuedCardConsumable(
    {
      ...consume,
      owed: undefined,
      consumedAs: input.clientMessageId,
      fingerprint: input.payloadFingerprint
    },
    current?.card ?? null
  )
  const owed = consume.owed ? (facts.owed ?? 'unavailable') : 'owed'
  if (owed !== 'owed') {
    throw new QueuedMessageNotOwedError(consume.messageId, owed)
  }
  return current
}
