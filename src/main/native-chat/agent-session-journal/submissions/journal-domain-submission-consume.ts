import type { JournalReopenFloor } from '../queued-messages/queued-message-pause-marks'
import { QUEUE_CARD_SENDER_KIND_SQL } from '../database/journal-submission-window-indexes'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import type Database from '../../../sqlite/sync-database'
import {
  journalMailSenderKey,
  type JournalMailCustody,
  type JournalMailQuery
} from '../writing/journal-writer-host-facts'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type { QueuedMessageOwed } from '../queued-messages/queued-message-consume-error'
import {
  isOrchestrationMessage,
  orchestrationMailNotice
} from '../../../../shared/agent-session/journal/agent-session-message-source'
import type { JournalWriterOperation } from '../writing/journal-writer-command'
import type {
  JournalDomainSubmissionFacts,
  JournalDomainSubmissionTarget
} from './journal-domain-submission-records'
import {
  journalDomainAdmittedPersonal,
  journalDomainQueueRow,
  readJournalDomainQueueRow,
  type JournalDomainQueueRow
} from '../journal-domain-queue-rows'
import { readJournalDomainQueuePauseContext } from '../queued-messages/journal-domain-queue-pauses'
import {
  queuePauseHoldingInContext,
  type QueuePauseContext
} from '../queued-messages/queued-message-pause'
import { assertQueuedCardConsumable } from '../queued-messages/journal-queue-mail-eligibility'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { QueuedMessageNotOwedError } from '../queued-messages/queued-message-consume-error'
import { queuedForSavedAgent, type QueuedMessageRow } from '../queued-messages/queued-message-table'

type Submission = Extract<JournalWriterOperation, { kind: 'submission' }>

type JournalDomainQueueSelection = {
  reopenFloor: JournalReopenFloor | null
  /** Wall-clock milliseconds that decide which persisted edit holds are live. */
  now: number
  steer: boolean
  activeTurnItemId?: string
  /** Manual sends pass edit holds; automatic delivery waits behind them. */
  automatic: boolean
  releasedMailTurn?: string
  mail?: JournalMailCustody
  /** Only other agents' mail may join a turn that has not taken in earlier mail yet. */
  mailOnly?: boolean
  /** False keeps mail out of a running turn, as for a person's card queued without steering. */
  mailJoinsTurn?: boolean | 'urgent'
  /** Model-step queue boundary while background work keeps the prompt open: `'drain'` drains
   *  a person's queued non-command follow-ups, Tasks and turn-sharing automation runs in order;
   *  `'hold'` keeps later mail behind them. */
  queueBoundary?: 'drain' | 'hold'
  /** Whether the running turn takes this card on its settings; one it can't take holds no mail. */
  cardJoinsTurn?: (card: QueuedMessageRow) => boolean
  /** Switching is released: the chat's agent, and whether it owes work, asked only once a card
   *  picked for another agent comes up. While it owes work that card waits unclaimed, and only
   *  other agents' cards, which that work may need, go past it; any card goes past waiting mail. */
  picks?: JournalQueuePicks
}

export type JournalQueuePicks = {
  owner: string
  /** A room seat's saved agent while it differs: its cards without a pick go there. */
  saved?: string
  owes?: boolean
}

// Read only while picks wait. Guarded like the journal's other payload filters, and the same terms
// as the journal_queue_agent_cards index, so later pages visit only agent cards: a malformed
// payload reads as no sender, so it waits like a person's.
const FROM_KIND = QUEUE_CARD_SENDER_KIND_SQL

export type JournalDomainQueuePick =
  | { kind: 'selected'; card: QueuedMessageRow | null; owed?: QueuedMessageOwed }
  | { kind: 'needs-custody'; source: JournalMailQuery }
  /** A card picked for another agent comes next: the host says whether the chat owes work. */
  | { kind: 'needs-owed-work' }

/** A read's pick; `custody` names the senders to answer before the same read can pick. */
export type JournalQueuePickAnswer = { card: QueuedMessageRow | null; custody?: JournalMailQuery }

export function journalQueuePickAnswer(pick: JournalDomainQueuePick): JournalQueuePickAnswer {
  return pick.kind === 'needs-custody'
    ? { card: null, custody: pick.source }
    : { card: pick.kind === 'selected' ? pick.card : null }
}

type CardPauseDisposition = 'ready' | 'held' | 'needs-owed-work'

function cardPauseDisposition(
  context: QueuePauseContext,
  card: QueuedMessageRow,
  picks: JournalQueuePicks | undefined,
  pick: JournalQueuePicks | undefined,
  pastHeldCard: boolean,
  isMail: boolean
): CardPauseDisposition {
  if (pastHeldCard) {
    return queuePauseHoldingInContext(context, card, false) ? 'held' : 'ready'
  }
  if (pick) {
    return queuePauseHoldingInContext(context, card, true) ? 'held' : 'ready'
  }
  if (!queuePauseHoldingInContext(context, card, false)) {
    return 'ready'
  }
  const savedSwitch = picks?.saved !== undefined && picks.saved !== picks.owner ? picks : undefined
  // Orchestration mail without a pick also moves to the room's saved agent once the old agent
  // owes no work. Not under a personal Stop: the switch then leaves the usage-limit pause standing.
  const canPassFailure =
    isMail &&
    savedSwitch !== undefined &&
    !card.targetSelection &&
    !card.body.command &&
    card.recovers === undefined &&
    !queuePauseHoldingInContext(context, card, true) &&
    !context.pauses.some((pause) => pause.reason === 'stopped')
  if (!canPassFailure) {
    return 'held'
  }
  if (savedSwitch.owes === undefined) {
    return 'needs-owed-work'
  }
  return savedSwitch.owes ? 'held' : 'ready'
}

type QueueMailLookup = (
  from: AgentMessageSource,
  laterMail: boolean
) => QueuedMessageOwed | 'pending' | undefined

/** Current ordered cards and exact edit holds are selected on one snapshot, a bounded page at a time. */
export function nextJournalDomainQueueCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  selection: JournalDomainQueueSelection,
  pauseHead?: SqliteRow
): JournalDomainQueuePick {
  const answers = selection.mail?.length ? new Map(selection.mail) : undefined
  const missing = answers && answers.size > 1 ? new Map<string, AgentMessageSource>() : undefined
  const lookup: QueueMailLookup = (from, laterMail) => {
    if (!answers) {
      return undefined
    }
    const key = journalMailSenderKey(from)
    const answer = answers.get(key)
    if (answer === undefined && laterMail && missing) {
      // Double the known prefix on each retry instead of rescanning it once per held card.
      missing.set(key, from)
      if (missing.size < answers.size) {
        return 'pending'
      }
    }
    return answer
  }
  const pick = scanQueueCards(db, target, selection, pauseHead, lookup)
  // A later card or barrier cannot decide the pick until the earlier mail has answers.
  return missing?.size ? { kind: 'needs-custody', source: [...missing.values()] } : pick
}

function scanQueueCards(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  selection: JournalDomainQueueSelection,
  pauseHead: SqliteRow | undefined,
  lookup: QueueMailLookup
): JournalDomainQueuePick {
  const { steer, automatic } = selection
  let after: { position: number; messageId: string } | undefined
  let pastUnavailableMail = false
  /** A Task goes unread only with the whole orchestration record, so no later card is worth asking. */
  let pastUnreadableTask = false
  let pastWaitingPick = false
  let pastHeldCard = false
  /** An earlier card could not join the running turn; later queue-mode follow-ups stay behind it. */
  let pastQueueBarrier = false
  /** An earlier boundary-eligible follow-up is waiting for the model-step boundary; later mail waits behind it. */
  let pastBoundaryQueuedCard = false
  for (;;) {
    const rows = db
      .prepare(`SELECT card.message_id,card.revision,card.state,card.position,card.payload_json,card.item_owner_json,
      ${selection.picks?.owes ? `${FROM_KIND} AS from_kind,` : ''}
      EXISTS(SELECT 1 FROM journal_edit_leases AS lease
        WHERE lease.session_id=card.session_id AND lease.epoch=card.epoch
          AND lease.message_id=card.message_id AND lease.card_revision=card.revision
          AND lease.expires_at>?) AS edit_held
      ${
        pauseHead
          ? `,EXISTS(SELECT 1 FROM journal_queue_clear_members member
        WHERE member.session_id=card.session_id AND member.epoch=card.epoch
          AND member.message_id=card.message_id) AS clear_member`
          : ''
      }
      FROM journal_queue_cards AS card WHERE card.session_id=? AND card.epoch=?
        AND card.state IN ('waiting','returned')
        ${after ? 'AND (card.position,card.message_id)>(?,?)' : ''}
        ${pastWaitingPick ? `AND ${FROM_KIND}='agent'` : ''}
      ORDER BY card.position,card.message_id LIMIT 64`)
      .all(
        selection.now,
        target.sessionId,
        target.epoch,
        ...(after ? [after.position, after.messageId] : [])
      )
    if (rows.length === 0) {
      return { kind: 'selected', card: null }
    }
    const context = readJournalDomainQueuePauseContext(
      db,
      target,
      selection.reopenFloor,
      rows.map((row) => String(row.message_id)),
      selection.releasedMailTurn,
      pauseHead
        ? {
            head: pauseHead,
            clearMembers: new Set(
              rows.filter((row) => row.clear_member).map((row) => String(row.message_id))
            )
          }
        : undefined
    )
    for (const row of rows) {
      // Past a waiting pick, a person's cards wait behind it; other agents' cards (mail, a task's
      // own preamble) may go, since the work the pick waits on can need them. Skipped undecoded,
      // edit hold or not, as later pages are.
      if (pastWaitingPick && row.from_kind !== 'agent') {
        after = { position: Number(row.position), messageId: String(row.message_id) }
        continue
      }
      if (automatic && row.edit_held) {
        return { kind: 'selected', card: null }
      }
      const { card } = readJournalDomainQueueRow(target.sessionId, row, false)
      after = { position: card.position, messageId: card.messageId }
      if (card.state !== 'waiting' || card.holdReason !== null) {
        continue
      }
      const mail = orchestrationMailNotice(card.body.from)
      const picks = selection.picks
      const picked =
        card.targetSelection?.agent ?? (queuedForSavedAgent(card) ? picks?.saved : undefined)
      const pick = picked !== undefined && picked !== picks?.owner ? picks : undefined
      // A failed turn holds only its own agent's work, and a held card keeps every pick behind it.
      const pause = cardPauseDisposition(context, card, picks, pick, pastHeldCard, mail !== null)
      if (pause === 'needs-owed-work') {
        return { kind: 'needs-owed-work' }
      }
      if (pause === 'held') {
        pastHeldCard = true
        continue
      }
      if (pick) {
        if (pick.owes === undefined) {
          return { kind: 'needs-owed-work' }
        }
        if (pick.owes) {
          // Mail only inherits the chat's staged agent; nobody chose to put later messages behind it.
          pastWaitingPick ||= !mail
          continue
        }
      }
      // A delayed follow-up may only join the turn its sender checked.
      if (
        steer &&
        card.steerIntoTurnItemId &&
        card.steerIntoTurnItemId !== selection.activeTurnItemId
      ) {
        pastQueueBarrier = true
        continue
      }
      // An owed Task is its assignee's only open Dispatch, so the turn it joins owes no other report.
      const task = isOrchestrationMessage(card.body.from) && !mail
      // Other unattended turns and runs whose result posts elsewhere wait for turn end.
      const boundaryCard =
        (card.body.origin === 'automation-run'
          ? card.body.automationRun?.sharesTurn === true && card.body.from === undefined
          : task || journalDomainAdmittedPersonal(card)) &&
        !selection.mailOnly &&
        !card.body.command &&
        !pastQueueBarrier &&
        !pastHeldCard &&
        !pick &&
        selection.cardJoinsTurn?.(card) !== false
      const boundaryEligible = boundaryCard && !pastUnavailableMail
      const joinsByBoundary = boundaryEligible && selection.queueBoundary === 'drain'
      const joins =
        card.deliveryMode === 'steer' ||
        (mail &&
          selection.mailJoinsTurn !== false &&
          (selection.mailJoinsTurn !== 'urgent' || mail.messages.some(({ urgent }) => urgent)) &&
          !pastBoundaryQueuedCard) ||
        joinsByBoundary
      if (steer && (card.body.command || !joins)) {
        pastQueueBarrier = true
        // Mail may answer what the running turn waits for, so a Task holds none back.
        if (boundaryCard && !task && selection.queueBoundary !== undefined) {
          pastBoundaryQueuedCard = true
        }
        continue
      }
      if (selection.mailOnly && !mail) {
        // A person's card that could go now holds every later card until earlier mail is taken in.
        return { kind: 'selected', card: null }
      }
      let owed: QueuedMessageOwed | undefined
      const { from } = card.body
      if (isOrchestrationMessage(from)) {
        if (pastUnreadableTask) {
          continue
        }
        const answer = lookup(from, mail !== null && pastUnavailableMail)
        if (answer === 'pending') {
          continue
        }
        owed = answer
        if (owed === undefined) {
          return { kind: 'needs-custody', source: from }
        }
        if (owed === 'unavailable') {
          pastUnavailableMail = true
          pastUnreadableTask ||= !mail
          continue
        }
      }
      return {
        kind: 'selected',
        card: {
          ...card,
          fingerprint: agentSessionSendBodyFingerprint(target.sessionId, card.body)
        },
        owed
      }
    }
    if (rows.length < 64) {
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
