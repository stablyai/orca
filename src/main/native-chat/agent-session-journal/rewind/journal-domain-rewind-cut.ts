import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  isPreStartWithdrawnRewindSubmission,
  isProvenUnwrittenRewindSubmission
} from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import { isStructuredAgentSessionStopNote } from '#shared/agent-session/view/structured-agent-session-stop-note-identity'
import { isStructuredAgentSessionStartFailureRow } from '#shared/agent-session/failures/structured-agent-session-start-failure-row-key'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import {
  JOURNAL_REWIND_CONTEXT,
  JOURNAL_REWIND_JOINS,
  JOURNAL_REWIND_NATIVE_TURN,
  JOURNAL_REWIND_THREAD,
  rewindMember,
  rewindPosition,
  rewindContextBindings,
  rewindRetainedTurns,
  rewindKept,
  type JournalRewindBoundary,
  type JournalRewindMembership
} from './journal-domain-rewind-membership'

export type JournalRewindSelection = {
  itemId: string
  provider: string
  nativeId: string
  portable?: boolean
}
export type JournalRewindCut = {
  floor: number
  providerItemId: string
} & (
  | { beforeTurnId: string; keptTurnId: string | null }
  | { beforeMessage: { sessionId: string; uuid: string } }
  | { freshSession: true }
  | { journalOnly: true }
)

function parseSubmission(scope: JournalSqlScope, raw: unknown): AgentJournalSubmission | null {
  if (typeof raw !== 'string') {
    return null
  }
  try {
    return scope.decode<AgentJournalSubmission>(raw)
  } catch {
    return null
  }
}

function posAtOrAfter(row: SqliteRow, boundary: JournalRewindBoundary): boolean {
  if (row.item_sequence === null) {
    return true
  }
  const seq = Number(row.item_sequence)
  const idx = Number(row.item_sequence_index)
  const ord = Number(row.item_ordinal)
  return (
    seq > boundary.sequence ||
    (seq === boundary.sequence &&
      (idx > boundary.sequenceIndex || (idx === boundary.sequenceIndex && ord >= boundary.ordinal)))
  )
}

function hasContradictoryProviderEvidence(row: SqliteRow): boolean {
  return (
    Number(row.send_queued ?? 0) !== 0 ||
    Number(row.send_echo_observed ?? 0) !== 0 ||
    row.send_provider_item_id !== null ||
    row.send_codex_thread_id !== null ||
    row.send_codex_turn_id !== null ||
    row.send_steer_turn_item_id !== null
  )
}

function isCleanUnwrittenSubmissionRow(
  scope: JournalSqlScope,
  row: SqliteRow,
  rawPayload: unknown
): boolean {
  if (row.send_dispatch_state !== 'rejected' || hasContradictoryProviderEvidence(row)) {
    return false
  }
  const send = parseSubmission(scope, rawPayload)
  return send !== null && isProvenUnwrittenRewindSubmission(send)
}

function hasItemProviderEvidence(row: SqliteRow, itemId: string): boolean {
  return (
    row.turn_id !== null ||
    row.provider_turn_id !== null ||
    row.codex_thread_id !== null ||
    row.codex_turn_id !== null ||
    row.legacy_provider_item_key !== null ||
    row.turn_item_id !== null ||
    Number(row.turn_marker) !== 0 ||
    row.opener_item_id !== null ||
    row.producer_agent_id !== null ||
    row.producer_parent_ref !== null ||
    Number(row.subagent_row) !== 0 ||
    row.turn_scope_kind === 'turn' ||
    row.turn_scope_kind === 'unknown' ||
    Number(row.context_clear) !== 0 ||
    parseAgentJournalItemKey(itemId)?.provider !== 'orca'
  )
}

function isAllowedSuffixItem(scope: JournalSqlScope, row: SqliteRow): boolean {
  const isLocalNote =
    Number(row.hidden) === 0 &&
    row.kind === 'status' &&
    (isStructuredAgentSessionStopNote(String(row.item_id)) ||
      isStructuredAgentSessionStartFailureRow(String(row.item_id)))
  if (isLocalNote) {
    return true
  }
  return (
    row.kind === 'message' &&
    row.message_role === 'user' &&
    isCleanUnwrittenSubmissionRow(scope, row, row.send_payload_json)
  )
}

function hasPriorVisibleRejectedSubmission(
  scope: JournalSqlScope,
  floor: number,
  boundary: JournalRewindBoundary
): boolean {
  const row = scope.db
    .prepare(`SELECT 1 FROM journal_items item
      JOIN journal_submission_attempts send
        ON send.session_id=item.session_id AND send.epoch=item.epoch
        AND send.item_id=item.item_id AND send.current=1
      WHERE item.session_id=? AND item.epoch=? AND item.hidden=0 AND item.sequence>?
        AND (item.sequence,item.sequence_index,item.ordinal)<(?,?,?)
        AND send.dispatch_state='rejected'
      LIMIT 1`)
    .get(...scope.prefix, floor, boundary.sequence, boundary.sequenceIndex, boundary.ordinal)
  return row !== undefined
}

function suffixNeverReachedProvider(
  scope: JournalSqlScope,
  boundary: JournalRewindBoundary
): boolean {
  const { db, prefix } = scope
  const items = db
    .prepare(`SELECT item.item_id,item.hidden,item.kind,item.message_role,item.turn_id,
      item.provider_turn_id,item.codex_thread_id,item.codex_turn_id,
      item.legacy_provider_item_key,item.turn_item_id,item.turn_marker,
      item.opener_item_id,item.producer_agent_id,item.producer_parent_ref,
      item.subagent_row,item.turn_scope_kind,item.context_clear,
      item.sequence AS item_sequence,item.sequence_index AS item_sequence_index,item.ordinal AS item_ordinal,
      send.queued AS send_queued,send.echo_observed AS send_echo_observed,
      send.provider_item_id AS send_provider_item_id,send.codex_thread_id AS send_codex_thread_id,
      send.codex_turn_id AS send_codex_turn_id,send.steer_turn_item_id AS send_steer_turn_item_id,
      send.dispatch_state AS send_dispatch_state,send.payload_json AS send_payload_json
      FROM journal_items item
      LEFT JOIN journal_submission_attempts send
        ON send.session_id=item.session_id AND send.epoch=item.epoch
        AND send.item_id=item.item_id AND send.current=1
      WHERE item.session_id=? AND item.epoch=?
        AND (item.sequence,item.sequence_index)>=(?,?)
      ORDER BY item.sequence,item.sequence_index,item.ordinal`)
    .iterate(...prefix, boundary.sequence, boundary.sequenceIndex)
  for (const row of items) {
    scope.examined(row)
    if (hasItemProviderEvidence(row, String(row.item_id))) {
      return false
    }
    if (posAtOrAfter(row, boundary) && !isAllowedSuffixItem(scope, row)) {
      return false
    }
  }
  const unsettled = db
    .prepare(`SELECT send.attempt_sequence,send.accepted_sequence,send.submitted_sequence,
      item.sequence AS item_sequence,item.sequence_index AS item_sequence_index,item.ordinal AS item_ordinal
      FROM journal_submission_attempts send INDEXED BY journal_submission_unsettled
      LEFT JOIN journal_items item
        ON item.session_id=send.session_id AND item.epoch=send.epoch AND item.item_id=send.item_id
      WHERE send.session_id=? AND send.epoch=? AND send.current=1
        AND send.dispatch_state IN ('pending','unknown')`)
    .iterate(...prefix)
  for (const row of unsettled) {
    scope.examined(row)
    if (
      row.item_sequence === null ||
      posAtOrAfter(row, boundary) ||
      Number(row.attempt_sequence) >= boundary.sequence ||
      (row.accepted_sequence !== null && Number(row.accepted_sequence) >= boundary.sequence) ||
      (row.submitted_sequence !== null && Number(row.submitted_sequence) >= boundary.sequence)
    ) {
      return false
    }
  }
  for (const [index, column] of [
    ['journal_submission_accepted_position', 'accepted_sequence'],
    ['journal_submission_submitted', 'submitted_sequence']
  ] as const) {
    const submissions = db
      .prepare(`SELECT send.dispatch_state AS send_dispatch_state,send.queued AS send_queued,
        send.echo_observed AS send_echo_observed,send.provider_item_id AS send_provider_item_id,
        send.codex_thread_id AS send_codex_thread_id,send.codex_turn_id AS send_codex_turn_id,
        send.steer_turn_item_id AS send_steer_turn_item_id,send.payload_json,
        item.sequence AS item_sequence,item.sequence_index AS item_sequence_index,item.ordinal AS item_ordinal
        FROM journal_submission_attempts send INDEXED BY ${index}
        LEFT JOIN journal_items item
          ON item.session_id=send.session_id AND item.epoch=send.epoch AND item.item_id=send.item_id
        WHERE send.session_id=? AND send.epoch=? AND send.current=1
          AND send.${column} IS NOT NULL AND send.${column}>=?`)
      .iterate(...prefix, boundary.sequence)
    for (const row of submissions) {
      scope.examined(row)
      if (row.item_sequence !== null && !posAtOrAfter(row, boundary)) {
        continue
      }
      if (!isCleanUnwrittenSubmissionRow(scope, row, row.payload_json)) {
        return false
      }
    }
  }
  const missingSequence = db
    .prepare(`SELECT send.attempt_sequence,
      send.dispatch_state AS send_dispatch_state,send.queued AS send_queued,
      send.echo_observed AS send_echo_observed,send.provider_item_id AS send_provider_item_id,
      send.codex_thread_id AS send_codex_thread_id,send.codex_turn_id AS send_codex_turn_id,
      send.steer_turn_item_id AS send_steer_turn_item_id,send.payload_json,
      item.sequence AS item_sequence,item.sequence_index AS item_sequence_index,item.ordinal AS item_ordinal
      FROM journal_submission_attempts send
      LEFT JOIN journal_items item
        ON item.session_id=send.session_id AND item.epoch=send.epoch AND item.item_id=send.item_id
      WHERE send.session_id=? AND send.epoch=? AND send.current=1
        AND send.accepted_sequence IS NULL AND send.submitted_sequence IS NULL`)
    .iterate(...prefix)
  for (const row of missingSequence) {
    scope.examined(row)
    const atOrAfter =
      (row.item_sequence !== null && posAtOrAfter(row, boundary)) ||
      (row.item_sequence === null && Number(row.attempt_sequence) >= boundary.sequence)
    if (atOrAfter && !isCleanUnwrittenSubmissionRow(scope, row, row.payload_json)) {
      return false
    }
  }
  return true
}

/** Provider indexes find the boundary; only its fixed-size plan crosses the reader channel. */
export function planJournalDomainRewindCut(scope: JournalSqlScope, target: JournalRewindSelection) {
  const { db, prefix } = scope
  const floor = Number(
    db
      .prepare(`SELECT MAX(sequence) AS sequence FROM journal_items
    INDEXED BY journal_items_context_clear
    WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1`)
      .get(...prefix)!.sequence ?? 0
  )
  const selected = db
    .prepare(`SELECT item.sequence,item.sequence_index,item.ordinal,
    send.dispatch_state AS send_dispatch_state,send.queued AS send_queued,
    send.echo_observed AS send_echo_observed,send.provider_item_id AS send_provider_item_id,
    send.codex_thread_id AS send_codex_thread_id,send.codex_turn_id AS send_codex_turn_id,
    send.steer_turn_item_id AS send_steer_turn_item_id,send.payload_json AS submission_json,
    CASE WHEN send.dispatch_state='accepted' THEN COALESCE(send.provider_item_id,item.item_id)
      ELSE item.item_id END AS provider_item_id
    FROM journal_items item ${JOURNAL_REWIND_JOINS}
    WHERE item.session_id=? AND item.epoch=? AND item.item_id=? AND item.hidden=0 AND item.sequence>?`)
    .get(...prefix, target.itemId, floor)
  if (!selected) {
    return null
  }
  scope.examined(selected)
  const providerItemId = String(selected.provider_item_id)
  const boundaryPos = rewindPosition(selected)
  const selectedSubmission = parseSubmission(scope, selected.submission_json)
  if (selected.send_dispatch_state !== null) {
    if (
      Number(selected.send_queued ?? 0) !== 0 ||
      (selectedSubmission && isQueuedAgentJournalSubmission(selectedSubmission))
    ) {
      return null
    }
    if (selected.send_dispatch_state === 'rejected') {
      if (
        !selectedSubmission ||
        !isPreStartWithdrawnRewindSubmission(selectedSubmission) ||
        hasContradictoryProviderEvidence(selected)
      ) {
        return null
      }
      if (suffixNeverReachedProvider(scope, boundaryPos)) {
        return {
          cut: { floor, providerItemId, journalOnly: true } satisfies JournalRewindCut,
          membership: {
            floor,
            boundary: boundaryPos,
            nativeId: target.nativeId,
            byTurnRecord: true,
            journalOnly: true
          } satisfies JournalRewindMembership
        }
      }
      if (target.portable && !hasPriorVisibleRejectedSubmission(scope, floor, boundaryPos)) {
        return {
          cut: { floor, providerItemId, freshSession: true } satisfies JournalRewindCut,
          membership: {
            floor,
            boundary: boundaryPos,
            nativeId: target.nativeId,
            byTurnRecord: true
          } satisfies JournalRewindMembership
        }
      }
      return null
    }
  }
  const key = parseAgentJournalItemKey(providerItemId)
  const messageAnchored =
    target.nativeId.length > 0 &&
    ((key?.provider === 'claude' && target.provider === 'claude') ||
      (key?.provider === 'zcode' && target.provider === 'zcode'))
  if (
    !target.portable &&
    !messageAnchored &&
    (target.nativeId.length === 0 ||
      key?.provider !== 'codex' ||
      target.provider !== 'codex' ||
      key.threadId !== target.nativeId)
  ) {
    return null
  }
  const membership: JournalRewindMembership = {
    floor,
    boundary: boundaryPos,
    nativeId: target.nativeId,
    byTurnRecord: messageAnchored || target.portable === true
  }
  if (target.portable) {
    const cut: JournalRewindCut = { floor, providerItemId, freshSession: true }
    return { cut, membership }
  }
  if (messageAnchored && (key?.provider === 'claude' || key?.provider === 'zcode')) {
    const cut: JournalRewindCut = {
      floor,
      providerItemId,
      beforeMessage: { sessionId: key.sessionId, uuid: key.uuid }
    }
    return { cut, membership }
  }
  if (key?.provider !== 'codex') {
    return null
  }
  const boundary = db
    .prepare(`${JOURNAL_REWIND_CONTEXT}, candidates AS (
    SELECT item_id FROM journal_items INDEXED BY journal_items_codex_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND codex_thread_id=? AND codex_turn_id=?
    UNION SELECT item_id FROM journal_submission_attempts INDEXED BY journal_submission_codex_turn
      WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='accepted' AND codex_thread_id=? AND codex_turn_id=?
    UNION SELECT item_id FROM journal_items INDEXED BY journal_items_provider_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND provider_turn_id=?
    UNION SELECT item.item_id FROM journal_items owner INDEXED BY journal_items_provider_turn
      CROSS JOIN journal_items item INDEXED BY journal_items_stop_turn
      WHERE owner.session_id=? AND owner.epoch=? AND owner.provider_turn_id=?
        AND item.session_id=owner.session_id AND item.epoch=owner.epoch AND item.hidden=0
        AND item.turn_item_id=owner.item_id AND item.turn_item_id IS NOT NULL)
    SELECT item.sequence,item.sequence_index,item.ordinal FROM rewind_context context
    CROSS JOIN candidates CROSS JOIN journal_items item ${JOURNAL_REWIND_JOINS}
    WHERE item.session_id=context.session_id AND item.epoch=context.epoch AND item.item_id=candidates.item_id
      AND item.hidden=0 AND item.sequence>context.floor AND (${rewindMember(false)})=?
    ORDER BY item.sequence,item.sequence_index,item.ordinal LIMIT 1`)
    .get(
      ...rewindContextBindings(scope, membership),
      ...prefix,
      key.threadId,
      key.turnId,
      ...prefix,
      key.threadId,
      key.turnId,
      ...prefix,
      key.turnId,
      ...prefix,
      key.turnId,
      key.turnId
    )
  if (!boundary) {
    return null
  }
  scope.examined(boundary)
  membership.boundary = rewindPosition(boundary)
  const last = db
    .prepare(`${rewindRetainedTurns(false)}, candidates AS (
    SELECT item_id FROM journal_items INDEXED BY journal_items_codex_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND codex_thread_id=? AND codex_turn_id IS NOT NULL
    UNION SELECT item_id FROM journal_submission_attempts INDEXED BY journal_submission_codex_turn
      WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='accepted' AND codex_thread_id=?),
    first_occurrences AS (
      SELECT ${JOURNAL_REWIND_NATIVE_TURN} AS turn_id,item.sequence,item.sequence_index,item.ordinal,
        ROW_NUMBER() OVER (PARTITION BY ${JOURNAL_REWIND_NATIVE_TURN}
          ORDER BY item.sequence,item.sequence_index,item.ordinal) AS occurrence
      FROM rewind_context context CROSS JOIN candidates CROSS JOIN journal_items item ${JOURNAL_REWIND_JOINS}
      WHERE item.session_id=context.session_id AND item.epoch=context.epoch AND item.item_id=candidates.item_id
        AND item.hidden=0 AND (${JOURNAL_REWIND_THREAD})=context.native_id
        AND (item.sequence<=context.floor OR (${rewindKept(false)})))
    SELECT turn_id FROM first_occurrences WHERE occurrence=1
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1`)
    .get(
      ...rewindContextBindings(scope, membership),
      ...prefix,
      key.threadId,
      ...prefix,
      key.threadId
    )
  if (last) {
    scope.examined(last)
  }
  const cut: JournalRewindCut = {
    floor,
    providerItemId,
    beforeTurnId: key.turnId,
    keptTurnId: last ? String(last.turn_id) : null
  }
  return { cut, membership }
}
