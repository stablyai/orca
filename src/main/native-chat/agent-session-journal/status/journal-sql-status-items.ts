import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import {
  JOURNAL_ASYNC_QUESTION_ROWS,
  JOURNAL_PERSON_PROMPT_ROWS
} from '../database/journal-async-question-index'
import { hasJournalLookupIndex } from '../database/journal-sql-index-presence'
import { AGENT_SESSION_REPLY_BOUNDARY_FRAME } from '#shared/agent-session/journal/agent-session-reply-boundary'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import {
  readJournalDomainStopStates,
  resolveJournalDomainDisplay,
  journalDomainDisplayTurnState
} from '../items/journal-domain-item-display'
import { parseAgentSessionLaunchedAccountJson } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import type { JournalStatusItem, JournalStatusItemSelection } from './journal-status-items'

const PAGE = 128

/** Select current metadata in keyset pages, then decode only the reached candidates. */
export function* sqlJournalStatusItems(
  scope: JournalSqlScope,
  item: (itemId: string) => AgentJournalRenderItem | undefined,
  selection: JournalStatusItemSelection
): Iterable<JournalStatusItem> {
  const raw = selection.kind === 'boundary' && selection.raw
  // Unary + on a parameter preserves the value and keeps SQLite from recompiling each ordered read.
  const predicates = ['session_id=+?', 'epoch=+?', ...(raw ? [] : ['hidden=0'])]
  const params: (string | number)[] = [...scope.prefix]
  let ascending = false
  let single = false
  let unordered = false
  let limit = PAGE
  let indexedBy = ''
  switch (selection.kind) {
    case 'clear':
      predicates.push('context_clear=1')
      // The visible-position index walks the whole chat when it has never been cleared.
      if (hasJournalLookupIndex(scope.db, 'journal_items_context_clear')) {
        indexedBy = 'INDEXED BY journal_items_context_clear'
      }
      single = true
      break
    case 'boundary':
      predicates.push('turn_marker=1')
      // The visible-position index scans every tool and text update after the last marker.
      indexedBy = raw
        ? 'INDEXED BY journal_items_raw_turn_marker'
        : 'INDEXED BY journal_items_turn_marker'
      single = true
      break
    case 'next-execution-turn':
      predicates.push(
        'root=1 AND turn_id IS NOT NULL AND queue_command_turn=0',
        '(sequence,sequence_index,ordinal)>(?,?,?)'
      )
      params.push(selection.after.sequence, selection.after.sequenceIndex, selection.after.ordinal)
      indexedBy = 'INDEXED BY journal_items_teardown_turn'
      ascending = single = true
      break
    case 'turns':
      predicates.push('turn_id IS NOT NULL')
      if (selection.root) {
        predicates.push('root=1')
        // Without stats SQLite ties on journal_items_status_turn and scans subagent turns.
        indexedBy = hasJournalLookupIndex(scope.db, 'journal_items_root_turn_position')
          ? 'INDEXED BY journal_items_root_turn_position'
          : 'INDEXED BY journal_items_status_turn'
      }
      ascending = selection.direction === 'asc'
      single = selection.first === true
      if (selection.before !== undefined) {
        predicates.push('sequence<?')
        params.push(selection.before)
      }
      if (selection.beforePosition) {
        predicates.push('(sequence,sequence_index,ordinal)<(?,?,?)')
        params.push(
          selection.beforePosition.sequence,
          selection.beforePosition.sequenceIndex,
          selection.beforePosition.ordinal
        )
      }
      break
    case 'prompt':
    case 'users':
      if (selection.kind === 'users' && selection.fromPerson) {
        predicates.push(JOURNAL_PERSON_PROMPT_ROWS)
        // Pin the additive partial index so stale sqlite_stat1 entries never scan agent mail via journal_items_status_prompt.
        if (hasJournalLookupIndex(scope.db, 'journal_items_person_prompt')) {
          indexedBy = 'INDEXED BY journal_items_person_prompt'
        }
      } else {
        predicates.push('prompt=1')
      }
      if (selection.kind === 'users') {
        if (selection.unknown) {
          predicates.push("turn_scope_kind='unknown'")
        }
        if (selection.after) {
          predicates.push('(sequence,sequence_index,ordinal)>(?,?,?)')
          params.push(
            selection.after.sequence,
            selection.after.sequenceIndex,
            selection.after.ordinal
          )
          ascending = true
        }
        if (selection.before) {
          predicates.push('(sequence,sequence_index,ordinal)<(?,?,?)')
          params.push(
            selection.before.sequence,
            selection.before.sequenceIndex,
            selection.before.ordinal
          )
        }
        if (selection.direction !== undefined) {
          ascending = selection.direction === 'asc'
        }
      }
      single = selection.kind === 'prompt'
      break
    case 'assistant-prose':
      predicates.push(
        "root=1 AND message_role='assistant' AND command_entry=0 AND assistant_prose=1"
      )
      if (selection.turnItemId !== undefined) {
        predicates.push('turn_item_id=?')
        params.push(selection.turnItemId)
        // Without stats SQLite walks the prose index and filters every row by turn.
        indexedBy = 'INDEXED BY journal_items_stop_turn'
      }
      break
    case 'assistant-after-turn':
      // The kind index skips the tool rows of long turns.
      predicates.push(
        "kind IN ('message','tool-added','automation-saved')",
        "(kind<>'message' OR (root=1 AND message_role='assistant' AND command_entry=0))",
        'turn_item_id IS NOT ?',
        'ordinal>?'
      )
      params.push(selection.turnItemId, selection.afterOrdinal)
      indexedBy = 'INDEXED BY journal_items_kind'
      break
    case 'async-question-candidates':
      // Newest first from the partial index; pin it so stale sqlite_stat1 entries never scan the whole chat.
      predicates.push(JOURNAL_ASYNC_QUESTION_ROWS)
      if (hasJournalLookupIndex(scope.db, 'journal_items_async_question')) {
        indexedBy = 'INDEXED BY journal_items_async_question'
      }
      break
    case 'assistant-exists':
      predicates.push("message_role='assistant'")
      single = unordered = true
      break
    case 'pending-prompts':
      predicates.push("kind IN ('approval','question') AND lifecycle_state='pending'")
      ascending = true
      break
    case 'scoped-statuses':
      predicates.push("kind='status' AND turn_item_id=?")
      params.push(selection.turnItemId)
      // Without stats SQLite walks journal_items_visible_position across the whole chat.
      indexedBy = 'INDEXED BY journal_items_stop_turn'
      ascending = true
      break
    case 'reply-boundaries': {
      // Bound journal_items_kind strictly to this turn even when a newer command turn (e.g. /compact) followed.
      const turnOrdinal =
        selection.afterOrdinal ??
        Number(
          scope.db
            .prepare(
              'SELECT ordinal FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?'
            )
            .get(...scope.prefix, selection.turnItemId)?.ordinal
        )
      if (!Number.isFinite(turnOrdinal)) {
        return
      }
      predicates.push(
        "root=1 AND kind='status' AND turn_item_id=?",
        `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.providerFrame.provider') END)=?`,
        `(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.providerFrame.kind') END)=?`,
        'ordinal>=?',
        'ordinal<=?',
        '(sequence,sequence_index,ordinal)<(?,?,?)'
      )
      params.push(
        selection.turnItemId,
        AGENT_SESSION_REPLY_BOUNDARY_FRAME.provider,
        AGENT_SESSION_REPLY_BOUNDARY_FRAME.kind,
        turnOrdinal,
        selection.before.ordinal,
        selection.before.sequence,
        selection.before.sequenceIndex,
        selection.before.ordinal
      )
      indexedBy = 'INDEXED BY journal_items_kind'
      // Most turns carry zero or one reply boundary; start with a 1-row page.
      limit = 1
      break
    }
    case 'tools':
      predicates.push(
        selection.running
          ? "root=1 AND kind='tool-call' AND lifecycle_state='running' AND (lifecycle_state IN ('running','pending') OR live_work=1)"
          : "root=1 AND kind IN ('tool-call','diff')"
      )
      predicates.push('(sequence,sequence_index,ordinal)>(?,?,?)')
      params.push(selection.after.sequence, selection.after.sequenceIndex, selection.after.ordinal)
      if (selection.turnItemId !== undefined) {
        predicates.push('turn_item_id=?')
        params.push(selection.turnItemId)
        indexedBy = 'INDEXED BY journal_items_status_tool'
        // Most calls end the walk immediately. Grow the page only for a teardown suffix.
        limit = 1
      }
      if (selection.before) {
        predicates.push('(sequence,sequence_index,ordinal)<(?,?,?)')
        params.push(
          selection.before.sequence,
          selection.before.sequenceIndex,
          selection.before.ordinal
        )
      }
      if (selection.running) {
        indexedBy = 'INDEXED BY journal_items_unsettled'
      }
      single = selection.turnItemId === undefined
      break
  }
  if ('floor' in selection && selection.floor) {
    predicates.push('sequence>?')
    params.push(selection.floor)
  }
  const maxRows =
    (selection.kind === 'turns' || selection.kind === 'users') && selection.maxRows !== undefined
      ? Math.max(0, Math.trunc(selection.maxRows))
      : undefined
  if (maxRows === 0) {
    return
  }
  // Status usually takes only the newest candidate. Grow pages when it walks further back.
  if (
    selection.kind === 'turns' ||
    selection.kind === 'users' ||
    selection.kind === 'assistant-prose'
  ) {
    limit = 1
  }
  const columns =
    selection.kind === 'reply-boundaries' || selection.kind === 'assistant-after-turn'
      ? ['ordinal']
      : raw
        ? ['sequence', 'ordinal']
        : ['sequence', 'sequence_index', 'ordinal']
  const order = columns.map((column) => `${column} ${ascending ? 'ASC' : 'DESC'}`).join(',')
  let after: number[] | undefined
  let fetched = 0
  for (;;) {
    const pageLimit = single
      ? 1
      : maxRows !== undefined
        ? Math.min(limit, maxRows - fetched)
        : limit
    if (pageLimit <= 0) {
      return
    }
    const cursor = after
      ? ` AND (${columns.join(',')})${ascending ? '>' : '<'}(${columns.map(() => '?').join(',')})`
      : ''
    const rows = scope.db
      .prepare(`SELECT item_id,sequence,sequence_index,ordinal
      FROM journal_items ${indexedBy}
      WHERE ${predicates.join(' AND ')}${cursor}
      ${unordered ? '' : `ORDER BY ${order}`} LIMIT +?`)
      .all(...params, ...(after ?? []), pageLimit)
    fetched += rows.length
    for (const row of rows) {
      scope.examined(row)
    }
    for (const row of rows) {
      const current = item(String(row.item_id))
      if (current) {
        yield {
          item: current,
          position: {
            sequence: Number(row.sequence),
            sequenceIndex: Number(row.sequence_index),
            ordinal: Number(row.ordinal)
          }
        }
      }
    }
    const last = rows.at(-1)
    if (
      single ||
      rows.length < pageLimit ||
      !last ||
      (maxRows !== undefined && fetched >= maxRows)
    ) {
      return
    }
    limit = Math.min(limit * 8, PAGE)
    after = columns.map((column) => Number(last[column]))
  }
}

export function sqlJournalStatusItem(
  scope: JournalSqlScope,
  row: SqliteRow,
  id: string,
  states?: ReturnType<typeof readJournalDomainStopStates>
) {
  scope.examined(row)
  const item = scope.decode<AgentJournalRenderItem>(row.payload_json)
  const stopStates =
    row.wire_version === AGENT_SESSION_ITEM_WIRE_VERSION
      ? undefined
      : (states ?? readJournalDomainStopStates(scope.db, scope, [id]))
  const displayed = resolveJournalDomainDisplay(
    item,
    row.wire_version,
    row.wire_json,
    stopStates && journalDomainDisplayTurnState(item, stopStates)
  )
  const launchAccount = parseAgentSessionLaunchedAccountJson(row.launch_account_json)
  return {
    item,
    displayed,
    hidden: Boolean(row.hidden),
    fence: Number(row.fence),
    ...(launchAccount ? { launchAccount } : {})
  }
}
