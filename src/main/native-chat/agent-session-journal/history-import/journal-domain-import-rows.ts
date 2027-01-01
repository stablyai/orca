import { journalForkStageHeld } from '../forks/journal-fork-stage-state'
import { retryImportedKimiReasoning } from '../maintenance/journal-kimi-reasoning-compaction'
import { insertJournalDomainImportedSubmission } from './journal-domain-import-submissions'
import {
  JOURNAL_DOMAIN_ITEM_COLUMNS,
  journalDomainItemColumns
} from '../items/journal-domain-item-read-columns'
import { journalDomainItemPlacement } from '../items/journal-domain-item-placement'
import type Database from '../../../sqlite/sync-database'
import { insertJournalDomainQueueRow, journalDomainQueueRow } from '../journal-domain-queue-rows'
import type { JournalDomainImportHeader, JournalDomainImportPage } from '../journal-domain-import'
import { writeJournalDomainItemNames } from '../items/journal-domain-item-names'
import {
  recordJournalLegacyChatRevision,
  settleJournalLegacyCopy
} from '../database/journal-legacy-source'
import { hydrateJournalStoredItem, journalStoredItemRow } from '../items/journal-stored-output-rows'
import { extractJournalItemOwner } from '../items/journal-item-owner-column'

export type JournalDomainImportState =
  | { state: 'converting'; epoch: null }
  | { state: 'ready'; epoch: string }

/**
 * A chat's head row is its ready mark: once written, domain state wins and the frozen source is
 * never read again. An unready chat imports the original under the profile lock.
 */
export function journalDomainImportState(
  db: Database.Database,
  sessionId: string
): JournalDomainImportState {
  const ready = db.prepare('SELECT epoch FROM journal_chat_state WHERE session_id=?').get(sessionId)
  if (ready?.epoch !== null && ready?.epoch !== undefined) {
    return { state: 'ready', epoch: String(ready.epoch) }
  }
  return { state: 'converting', epoch: null }
}

/**
 * One page in the writer transaction. Rows keep their restored identities, so a restarted import
 * rewrites nothing it already inserted; a ready chat's rows are never touched from source.
 */
export function insertJournalDomainImportPage(
  db: Database.Database,
  target: Pick<JournalDomainImportHeader, 'sessionId' | 'epoch'>,
  page: JournalDomainImportPage
): boolean {
  if (!db.isTransaction) {
    throw new Error('journal domain import requires its writer transaction')
  }
  if (
    db
      .prepare('SELECT 1 FROM journal_chat_state WHERE session_id=? AND epoch IS NOT NULL')
      .get(target.sessionId)
  ) {
    return false
  }
  if (journalForkStageHeld(db, target.sessionId)) {
    throw new Error('fork stage owns this child')
  }
  const prefix = [target.sessionId, target.epoch] as const
  switch (page.kind) {
    case 'items': {
      insertJournalDomainItemRows(db, target, page.rows)
      break
    }
    case 'tombstones': {
      const insert =
        db.prepare(`INSERT INTO journal_item_tombstones(session_id,epoch,item_id,revision)
        VALUES(?,?,?,?) ON CONFLICT DO NOTHING`)
      for (const { itemId, revision } of page.rows) {
        insert.run(...prefix, itemId, revision)
      }
      break
    }
    case 'aliases': {
      const insert = db.prepare(`INSERT INTO journal_item_aliases(session_id,epoch,provider_item_id,
        item_id,echo_declared,echo_json) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
      for (const { providerItemId, itemId, echo } of page.rows) {
        insert.run(
          ...prefix,
          providerItemId,
          itemId,
          Number(echo !== undefined),
          echo ? JSON.stringify(echo.value ?? null) : null
        )
      }
      break
    }
    case 'attempts':
      for (const attempt of page.rows) {
        insertJournalDomainImportedSubmission(db, target, attempt)
      }
      break
    case 'receipts': {
      const insert =
        db.prepare(`INSERT INTO journal_send_receipts(session_id,epoch,message_id,cursor_sequence,payload_json)
        VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`)
      for (const receipt of page.rows) {
        insert.run(
          ...prefix,
          receipt.clientMessageId,
          receipt.cursor.sequence,
          JSON.stringify(receipt)
        )
      }
      break
    }
    case 'cards':
      for (const card of page.rows) {
        if (!journalDomainQueueRow(db, target, card.messageId)) {
          insertJournalDomainQueueRow(db, target, card)
        }
      }
      break
    case 'settlements': {
      const insert = db.prepare(`INSERT INTO journal_settlements(session_id,epoch,settlement_id)
        VALUES(?,?,?) ON CONFLICT DO NOTHING`)
      for (const { settlementId } of page.rows) {
        insert.run(...prefix, settlementId)
      }
      break
    }
    case 'input-end-observations': {
      const insert =
        db.prepare(`INSERT INTO journal_input_end_observations(session_id,epoch,source_item_key,observation_json)
        VALUES(?,?,?,?) ON CONFLICT DO NOTHING`)
      for (const { sourceItemKey, observation } of page.rows) {
        insert.run(...prefix, sourceItemKey, JSON.stringify(observation))
      }
      break
    }
    case 'activity': {
      const insert =
        db.prepare(`INSERT INTO journal_provider_activity(session_id,epoch,fence,last_activity_at)
        VALUES(?,?,?,?) ON CONFLICT DO NOTHING`)
      for (const { fence, lastActivityAt } of page.rows) {
        insert.run(...prefix, fence, lastActivityAt)
      }
      break
    }
    case 'removed-turns': {
      const insert = db.prepare(`INSERT INTO journal_removed_turns(session_id,epoch,turn_id)
        VALUES(?,?,?) ON CONFLICT DO NOTHING`)
      for (const { turnId } of page.rows) {
        insert.run(...prefix, turnId)
      }
      break
    }
    case 'queue-clear-members': {
      const insert =
        db.prepare(`INSERT INTO journal_queue_clear_members(session_id,epoch,message_id)
        VALUES(?,?,?) ON CONFLICT DO NOTHING`)
      for (const { messageId } of page.rows) {
        insert.run(...prefix, messageId)
      }
      break
    }
  }
  return true
}

/**
 * Written after every page: the head marks the chat ready. No replay events exist for imported
 * history, so the retained boundary is the head and any older cursor takes a snapshot reset.
 */
export function finishJournalDomainImport(
  db: Database.Database,
  header: JournalDomainImportHeader
): string {
  if (!db.isTransaction) {
    throw new Error('journal domain import requires its writer transaction')
  }
  if (journalForkStageHeld(db, header.sessionId)) {
    throw new Error('fork stage owns this child')
  }
  const { head } = header
  const publish =
    db.prepare(`INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,retained_sequence,
    highest_fence,context_boundary,last_activity_at,derived_turn_item_id,history_origin_json,queue_latest_stop_json,
    queue_manual_stop_json,queue_resumed_sequence,queue_reopened_sequence,queue_held_sequence,queue_clear_sequence,
    queue_clear_operation_id,queue_clear_lifted,queue_failure_boundary,accepted_handover_sequence) VALUES(
    COALESCE((SELECT CASE WHEN json_valid(record_json) AND json_type(record_json,'$.location.workspaceId')='text' THEN NULLIF(json_extract(record_json,'$.location.workspaceId'),'') END FROM agent_session_records WHERE session_id=?),?),
    ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(session_id) DO UPDATE SET
      workspace_id=excluded.workspace_id,epoch=excluded.epoch,last_sequence=excluded.last_sequence,retained_sequence=excluded.retained_sequence,
      highest_fence=excluded.highest_fence,context_boundary=excluded.context_boundary,
      last_activity_at=excluded.last_activity_at,derived_turn_item_id=excluded.derived_turn_item_id,
      history_origin_json=excluded.history_origin_json,
      queue_latest_stop_json=excluded.queue_latest_stop_json,queue_manual_stop_json=excluded.queue_manual_stop_json,
      queue_resumed_sequence=excluded.queue_resumed_sequence,queue_reopened_sequence=excluded.queue_reopened_sequence,
      queue_held_sequence=excluded.queue_held_sequence,queue_restart_released_sequence=0,queue_mail_held_sequence=0,
      queue_lost_held_json=NULL,
      queue_clear_sequence=excluded.queue_clear_sequence,queue_clear_operation_id=excluded.queue_clear_operation_id,
      queue_clear_lifted=excluded.queue_clear_lifted,queue_failure_boundary=excluded.queue_failure_boundary,
      accepted_handover_sequence=excluded.accepted_handover_sequence,queue_revision=0
    WHERE journal_chat_state.epoch IS NULL`)
  const { changes } = publish.run(
    header.sessionId,
    header.workspaceId,
    header.sessionId,
    header.epoch,
    head.lastSequence,
    head.lastSequence,
    head.highestFence,
    head.contextBoundary,
    head.lastActivityAt,
    head.derivedTurnItemId,
    head.historyOrigin === null ? null : JSON.stringify(head.historyOrigin),
    head.queuePauseMarks.latestStop ? JSON.stringify(head.queuePauseMarks.latestStop) : null,
    head.queuePauseMarks.manualStop === undefined
      ? null
      : JSON.stringify(head.queuePauseMarks.manualStop),
    head.queuePauseMarks.resumedSequence,
    head.queuePauseMarks.reopenedSequence,
    // A legacy mark's cause is unknown, so it waits for the person and is never released.
    head.queuePauseMarks.reopenedSequence,
    head.queuePauseMarks.cleared?.sequence ?? null,
    head.queuePauseMarks.cleared?.operationId ?? null,
    Number(head.queuePauseMarks.cleared?.lifted ?? false),
    head.queueFailureBoundary,
    head.acceptedHandoverSequence ?? 0
  )
  const state = journalDomainImportState(db, header.sessionId)
  if (state.state !== 'ready') {
    throw new Error('journal domain import did not publish its chat head')
  }
  if (changes && head.lastSequence > 0) {
    retryImportedKimiReasoning(db, header.sessionId, header.epoch)
  }
  if (header.sourceRevision) {
    recordJournalLegacyChatRevision(db, header.sessionId, header.sourceRevision)
  }
  settleJournalLegacyCopy(db, header.sessionId)
  return state.epoch
}

/** Shared scalar/row construction; the fork owner alone selects ordered replacement semantics. */
export function insertJournalDomainItemRows(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  rows: Extract<JournalDomainImportPage, { kind: 'items' }>['rows'],
  replace = false,
  writeNames = true,
  prepared?: ReturnType<typeof prepareJournalDomainItemRow>
): readonly string[] {
  let names: readonly string[] = []
  const prefix = [target.sessionId, target.epoch] as const
  const insert = db.prepare(`INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,
        sequence,sequence_index,owner_fence,execution_owner,payload_json,hidden,original_stop_note_json,
        queue_command_turn,queue_failed_outcome,queue_failed_at,queue_failure_witnessed_through,queue_failure_report_turn_item_id,
        placement_json,${JOURNAL_DOMAIN_ITEM_COLUMNS.join(',')},output_blob,item_owner_json)
        VALUES(${Array.from({ length: 20 + JOURNAL_DOMAIN_ITEM_COLUMNS.length }, () => '?').join(',')}) ${replace ? `ON CONFLICT(session_id,epoch,item_id) DO UPDATE SET ${['ordinal', 'revision', 'sequence', 'sequence_index', 'owner_fence', 'execution_owner', 'payload_json', 'hidden', 'original_stop_note_json', 'queue_command_turn', 'queue_failed_outcome', 'queue_failed_at', 'queue_failure_witnessed_through', 'queue_failure_report_turn_item_id', 'placement_json', ...JOURNAL_DOMAIN_ITEM_COLUMNS].map((column) => `${column}=excluded.${column}`).join(',')},output_blob=CASE WHEN ? THEN journal_items.output_blob ELSE excluded.output_blob END,item_owner_json=excluded.item_owner_json,launch_account_json=journal_items.launch_account_json` : 'ON CONFLICT DO NOTHING'}`)
  for (const entry of rows) {
    const item = hydrateJournalStoredItem(db, prefix, entry.item)
    const displayed = entry.displayed && hydrateJournalStoredItem(db, prefix, entry.displayed)
    const extractedItem = extractJournalItemOwner(item)
    const extractedDisplayed = displayed
      ? displayed === item
        ? extractedItem
        : extractJournalItemOwner(displayed)
      : undefined
    const encoded =
      (extractedItem.item === entry.item && extractedDisplayed?.item === entry.displayed
        ? prepared
        : undefined) ?? prepareJournalDomainItemRow(extractedItem.item, extractedDisplayed?.item)
    const { metadata, placement } = encoded
    const row = journalStoredItemRow(
      db,
      prefix,
      extractedItem.item,
      encoded.payload,
      encoded.values
    )
    const result = insert.run(
      ...prefix,
      item.itemId,
      entry.ordinal,
      item.revision,
      item.sequence,
      item.sequenceIndex ?? 0,
      entry.ownerFence,
      entry.executionOwner,
      row.payload,
      Number(entry.hidden),
      entry.originalStopNoteJson,
      Number(entry.queueCommandTurn),
      Number(entry.queueFailedOutcome),
      entry.queueFailedAt,
      entry.queueFailureWitnessedThrough,
      entry.queueFailureReportTurnItemId,
      placement,
      ...row.values,
      row.blob,
      extractedItem.ownerJson,
      ...(replace ? [Number(row.keep)] : [])
    )
    names = metadata.namedSubagentIds
    if (writeNames && Number(result.changes) > 0) {
      writeJournalDomainItemNames(
        db,
        target,
        item,
        { ordinal: entry.ordinal, hidden: entry.hidden },
        metadata.namedSubagentIds
      )
    }
  }

  return names
}

/** Account every encoded presentation/index form before admitting the private row-transform unit. */
export function prepareJournalDomainItemRow(
  item: Parameters<typeof journalDomainItemColumns>[0],
  displayed: Parameters<typeof journalDomainItemColumns>[2] = item
) {
  const payload = JSON.stringify(item)
  const { metadata, values } = journalDomainItemColumns(item, payload, displayed, 'serializedItem')
  const placement = journalDomainItemPlacement(item)
  const bytes = [payload, placement, ...values].reduce<number>(
    (total, v) =>
      total +
      (v instanceof Uint8Array ? v.byteLength : typeof v === 'string' ? Buffer.byteLength(v) : 8),
    0
  )
  return { payload, metadata, values, placement, bytes }
}
