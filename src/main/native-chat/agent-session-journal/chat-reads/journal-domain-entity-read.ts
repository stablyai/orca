import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalAcceptanceReceipt
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlPointRead, JournalSqlPointReadResult } from '../journal-sql-point-read'
import type { JournalSqlScope } from './journal-sql-scope'
import { readJournalDomainItemDetail } from '../items/journal-domain-item-presentation'
import { journalContextEpoch } from '../context-epochs/journal-context-epoch'
import { readJournalDomainSubmissionBody } from '../submissions/journal-domain-submission-records'
import type { JournalHistoryOrigin } from '../context-epochs/journal-history-origin'
import type { JournalLatestStop } from '../context-epochs/journal-stop-turn-end'
import { providerTimelineKeyPart } from '../../agent-session-timeline/provider-timeline-identity'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import { parseAgentSessionLaunchedAccountJson } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { boundedStoredJson, boundedStoredJsonSql } from '../output/journal-stored-json-bounds'
import { readJournalDomainWaitingCardCount } from '../queued-messages/journal-domain-queue-revision'

type JournalDomainEntityRead = Extract<
  JournalSqlPointRead['operation'],
  {
    kind:
      | 'metadata'
      | 'provider-turn-in-namespace'
      | 'saved-item-ids'
      | 'item'
      | 'item-detail'
      | 'item-launch-account'
      | 'handoff-carrier'
      | 'submission'
      | 'submission-body'
      | 'acceptance'
      | 'item-provenance'
      | 'has-recorded-item'
      | 'has-items'
      | 'presentation-removed'
      | 'canonical-item-id'
      | 'provider-activity'
      | 'latest-stop'
      | 'turn-removed'
  }
>

const NEWEST_TURN_SCAN_LIMIT = 64

/** Named identities and fixed-size head facts come from the ready current epoch. */
export function readJournalDomainEntity(
  scope: JournalSqlScope,
  operation: JournalDomainEntityRead
): JournalSqlPointReadResult {
  const { db, prefix } = scope
  switch (operation.kind) {
    case 'provider-turn-in-namespace':
      return { kind: operation.kind, present: hasProviderTurnInNamespace(scope, operation) }
    case 'saved-item-ids':
      return {
        kind: operation.kind,
        itemIds: db
          .prepare(`SELECT item.item_id FROM json_each(?) wanted
          CROSS JOIN journal_items item
          WHERE item.session_id=? AND item.epoch=? AND item.item_id=wanted.value
          AND item.hidden=0 ORDER BY wanted.key`)
          .all(JSON.stringify(operation.itemIds), ...prefix)
          .map((row) => String(row.item_id))
      }
    case 'metadata':
      return readJournalMetadata(scope)
    case 'item-detail':
      return {
        kind: operation.kind,
        item: readJournalDomainItemDetail(db, scope, operation.itemId)
      }
    case 'item': {
      const row = db
        .prepare(`SELECT ${boundedStoredJsonSql('payload_json', 'payload_json')},item_owner_json FROM journal_items
        WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
        .get(...prefix, operation.itemId)
      const item: AgentJournalRenderItem | null = row
        ? readJournalStoredItem(
            db,
            prefix,
            boundedStoredJson(row, 'payload_json'),
            undefined,
            row.item_owner_json
          )
        : null
      return { kind: operation.kind, item }
    }
    case 'item-launch-account': {
      const row = db
        .prepare(`SELECT turn.launch_account_json FROM journal_items item
        LEFT JOIN journal_item_aliases alias ON alias.session_id=item.session_id
          AND alias.epoch=item.epoch AND alias.provider_item_id=item.turn_item_id
        JOIN journal_items turn ON turn.session_id=item.session_id AND turn.epoch=item.epoch
          AND turn.item_id=COALESCE(alias.item_id,item.turn_item_id)
        WHERE item.session_id=? AND item.epoch=? AND item.item_id=? AND item.hidden=0`)
        .get(...prefix, operation.itemId)
      return {
        kind: operation.kind,
        account: parseAgentSessionLaunchedAccountJson(row?.launch_account_json)
      }
    }
    case 'handoff-carrier': {
      const row = db
        .prepare(`SELECT attempt.payload_json FROM journal_items item
          LEFT JOIN journal_submission_attempts attempt ON attempt.session_id=item.session_id
            AND attempt.epoch=item.epoch AND attempt.message_id=? AND attempt.current=1
          WHERE item.session_id=? AND item.epoch=? AND item.item_id=? AND item.hidden=0`)
        .get(
          operation.clientMessageId,
          ...prefix,
          agentJournalSubmissionKey(operation.clientMessageId)
        )
      return {
        kind: operation.kind,
        retained: !!row,
        submission: row?.payload_json ? JSON.parse(String(row.payload_json)) : undefined
      }
    }
    case 'submission': {
      const row = db
        .prepare(`SELECT payload_json FROM journal_submission_attempts
        WHERE session_id=? AND epoch=? AND message_id=? AND current=1`)
        .get(...prefix, operation.clientMessageId)
      const submission: AgentJournalSubmission | undefined = row
        ? JSON.parse(String(row.payload_json))
        : undefined
      return { kind: 'submission', submission }
    }
    case 'submission-body':
      return {
        kind: 'submission-body',
        body: readJournalDomainSubmissionBody(
          db,
          { sessionId: scope.sessionId, epoch: scope.epoch },
          operation.clientMessageId,
          operation.family
        )
      }
    case 'acceptance':
      return {
        kind: operation.kind,
        receipt: readAcceptanceReceipt(scope, operation.clientMessageId)
      }
    case 'item-provenance':
      return { kind: operation.kind, provenance: readItemProvenance(scope, operation.itemId) }
    case 'has-recorded-item':
      return {
        kind: 'has-recorded-item',
        recorded:
          db
            .prepare(`SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?
        UNION ALL SELECT 1 FROM journal_item_tombstones WHERE session_id=? AND epoch=? AND item_id=? LIMIT 1`)
            .get(...prefix, operation.itemId, ...prefix, operation.itemId) !== undefined
      }
    case 'has-items':
      return {
        kind: 'has-items',
        hasItems:
          db
            .prepare(
              `SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 LIMIT 1`
            )
            .get(...prefix) !== undefined
      }
    case 'presentation-removed': {
      const itemId = readCanonicalItemId(scope, operation.itemId)
      return {
        kind: 'presentation-removed',
        removed:
          db
            .prepare(`SELECT 1 FROM journal_item_tombstones WHERE session_id=? AND epoch=? AND item_id=?
        UNION ALL SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=1 LIMIT 1`)
            .get(...prefix, itemId, ...prefix, itemId) !== undefined
      }
    }
    case 'canonical-item-id':
      return { kind: 'canonical-item-id', itemId: readCanonicalItemId(scope, operation.itemId) }
    case 'provider-activity': {
      const row = db
        .prepare(`SELECT last_activity_at FROM journal_provider_activity
        WHERE session_id=? AND epoch=? AND fence=?`)
        .get(...prefix, operation.fence)
      return { kind: 'provider-activity', at: row ? Number(row.last_activity_at) : undefined }
    }
    case 'latest-stop': {
      const row = db
        .prepare(`SELECT queue_latest_stop_json FROM journal_chat_state
        WHERE session_id=? AND epoch=?`)
        .get(...prefix)!
      const stop: JournalLatestStop | null =
        row.queue_latest_stop_json === null ? null : JSON.parse(String(row.queue_latest_stop_json))
      return { kind: 'latest-stop', stop }
    }
    case 'turn-removed':
      return {
        kind: 'turn-removed',
        removed:
          db
            .prepare(`SELECT 1 FROM journal_removed_turns
        WHERE session_id=? AND epoch=? AND turn_id=?`)
            .get(...prefix, operation.turnId) !== undefined
      }
  }
}

function readCanonicalItemId({ db, prefix }: JournalSqlScope, itemId: string): string {
  const alias = db
    .prepare(`SELECT item_id FROM journal_item_aliases
      WHERE session_id=? AND epoch=? AND provider_item_id=?`)
    .get(...prefix, itemId)
  return alias ? String(alias.item_id) : itemId
}

/** Whether a turn of this provider thread is saved, or one may have run since `sinceFence`. */
function hasProviderTurnInNamespace(
  { db, prefix }: JournalSqlScope,
  operation: Extract<JournalDomainEntityRead, { kind: 'provider-turn-in-namespace' }>
): boolean {
  const prefixKey = `p:${providerTimelineKeyPart(operation.namespace)}:`
  // Codex rows name their thread in columns and an accepted send proves Codex saw the thread.
  const named =
    db
      .prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_named_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL
      AND turn_id>=? AND turn_id<?
      UNION ALL SELECT 1 FROM journal_items INDEXED BY journal_items_codex_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND codex_thread_id=? AND codex_turn_id IS NOT NULL
      UNION ALL SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_codex_turn
      WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='accepted' AND codex_thread_id=?
      LIMIT 1`)
      .get(
        ...prefix,
        prefixKey,
        `${prefixKey.slice(0, -1)};`,
        ...prefix,
        operation.namespace,
        ...prefix,
        operation.namespace
      ) !== undefined
  // A provider turn row whose opener is Orca's own send names no thread; fences only grow, so
  // the newest one shows whether a turn ran since `sinceFence`. Orca's `/compact` command turns
  // don't count; past a bounded run of them, nothing is proven unexchanged.
  const { sinceFence } = operation
  const newestTurns =
    named || sinceFence === undefined
      ? []
      : db
          .prepare(`SELECT owner_fence,turn_id FROM journal_items INDEXED BY journal_items_kind
      WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn'
      ORDER BY ordinal DESC LIMIT ?`)
          .all(...prefix, NEWEST_TURN_SCAN_LIMIT)
  const newestProviderTurn = newestTurns.find((row) => !String(row.turn_id).startsWith('compact:'))
  return (
    named ||
    (sinceFence !== undefined &&
      (newestProviderTurn
        ? Number(newestProviderTurn.owner_fence) >= sinceFence
        : newestTurns.length === NEWEST_TURN_SCAN_LIMIT))
  )
}

function readJournalMetadata(scope: JournalSqlScope): JournalSqlPointReadResult {
  const { db, prefix } = scope
  const head = db
    .prepare(`SELECT last_sequence,retained_sequence,highest_fence,
    last_activity_at,context_boundary,history_origin_json,queue_revision FROM journal_chat_state
    WHERE session_id=? AND epoch=?`)
    .get(...prefix)!
  const sequence = Number(head.last_sequence)
  const historyOrigin: JournalHistoryOrigin | null =
    head.history_origin_json === null ? null : JSON.parse(String(head.history_origin_json))
  return {
    kind: 'metadata',
    cursor: {
      epoch: journalContextEpoch(scope.epoch, Number(head.context_boundary)),
      sequence
    },
    physicalCursor: { epoch: scope.epoch, sequence },
    oldestSequence: Number(head.retained_sequence),
    highestFence: Number(head.highest_fence),
    queueRevision: `${scope.epoch}:${Number(head.queue_revision)}`,
    queueWaitingCount: readJournalDomainWaitingCardCount(db, scope.sessionId, scope.epoch),
    lastActivityAt: Number(head.last_activity_at),
    historyOrigin
  }
}

function readAcceptanceReceipt(
  scope: JournalSqlScope,
  clientMessageId: string
): AgentJournalAcceptanceReceipt | null {
  const { db, prefix } = scope
  const row = db
    .prepare(`SELECT receipt.payload_json,head.context_boundary
    FROM journal_send_receipts receipt JOIN journal_chat_state head
      ON head.session_id=receipt.session_id AND head.epoch=receipt.epoch
    WHERE receipt.session_id=? AND receipt.epoch=? AND receipt.message_id=?`)
    .get(...prefix, clientMessageId)
  const receipt: AgentJournalAcceptanceReceipt | null = row
    ? JSON.parse(String(row.payload_json))
    : null
  return (
    receipt && {
      ...receipt,
      cursor: {
        ...receipt.cursor,
        epoch: journalContextEpoch(scope.epoch, Number(row!.context_boundary))
      }
    }
  )
}

function readItemProvenance(
  scope: JournalSqlScope,
  itemId: string
): Extract<JournalSqlPointReadResult, { kind: 'item-provenance' }>['provenance'] {
  const { db, prefix } = scope
  const alias = db
    .prepare(`SELECT echo_declared,echo_json FROM journal_item_aliases
    WHERE session_id=? AND epoch=? AND provider_item_id=?`)
    .get(...prefix, itemId)
  const row = db
    .prepare(`SELECT owner_fence,execution_owner FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id=?`)
    .get(...prefix, readCanonicalItemId(scope, itemId))
  return {
    ...(alias?.echo_declared ? { echoOf: JSON.parse(String(alias.echo_json)) } : {}),
    ownerFence: row ? Number(row.owner_fence) : undefined,
    executionOwner:
      row?.execution_owner === null || row?.execution_owner === undefined
        ? undefined
        : Number(row.execution_owner)
  }
}
