import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  automaticSwitchNoteClientMessageId,
  readAutomaticSwitchMove
} from '#shared/agent-session/journal/automatic-switch-note'
import type { AgentSessionLaunchedAccount } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  hostUsageLimitContinueTag,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT
} from '../../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { turnSignedOut } from '../continuation/journal-sql-signed-out-continue'
import { hasJournalLookupIndex } from '../database/journal-sql-index-presence'
import { JOURNAL_TURN_WORK_KIND_SQL } from '../database/journal-submission-window-indexes'
import { inputForUserItem } from '../journal-sql-status-cuts'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import {
  readJournalSqlTurnPredictionDenied,
  readJournalSqlTurnUsageLimit
} from '../status/journal-sql-usage-limit-lookup'

const MAX_TURNS = 64

export type JournalAccountMove = {
  turnItemId: string
  /** The message that opened the turn, when one did. */
  messageId?: string
  accountId: string
  fromFence: number
  noteId: string
  /** Turns an account stopped since the last one that worked, newest first. */
  stoppedTurnIds: string[]
  /** The account the newest of them found signed out. */
  signedOutId?: string
  /** Moves an older build wrote here before the account worked. */
  written: string[]
}

/** Turns somebody asked for, newest first: no slash commands. A turn the agent opened itself never
 *  counts as work, so only a failed one is kept: it can be the stop. */
function requestedTurns(state: JournalSqlStatusContext, through?: string): string[] {
  const { db, prefix } = state.scope
  return db
    .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_teardown_turn
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND turn_id IS NOT NULL
      AND queue_command_turn=0 AND (opener_item_id IS NOT item_id OR queue_failed_outcome=1)
      AND sequence>?
      ${
        through === undefined
          ? ''
          : `AND (sequence,sequence_index,ordinal)<=(SELECT sequence,sequence_index,ordinal
        FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?)`
      }
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT ${MAX_TURNS}`)
    .all(...prefix, state.contextFloor(), ...(through === undefined ? [] : [...prefix, through]))
    .map((row) => String(state.scope.examined(row).item_id))
}

const openedItself = (state: JournalSqlStatusContext, id: string) =>
  readAgentJournalTurn(state.displayed(id)?.body)?.userItemId === id

function worked(state: JournalSqlStatusContext, id: string): boolean {
  if (openedItself(state, id)) {
    return false
  }
  if (readAgentJournalTurnOutcome(readAgentJournalTurn(state.displayed(id)?.body)) === 'success') {
    return true
  }
  const { db, prefix } = state.scope
  const index = hasJournalLookupIndex(db, 'journal_items_turn_work_position')
    ? 'journal_items_turn_work_position'
    : 'journal_items_stop_turn'
  return !!db
    .prepare(`SELECT 1 FROM journal_items INDEXED BY ${index}
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=? AND root=1 AND ${JOURNAL_TURN_WORK_KIND_SQL}
      AND (kind='tool-call' OR assistant_prose=1) LIMIT 1`)
    .get(...prefix, id)
}

const stoppedByAccount = (state: JournalSqlStatusContext, id: string) =>
  Boolean(turnSignedOut(state, id, 0)) ||
  readJournalSqlTurnUsageLimit(state, id) !== null ||
  readJournalSqlTurnPredictionDenied(state, id)

const openedBy = (state: JournalSqlStatusContext, id: string) =>
  inputForUserItem(state, readAgentJournalTurn(state.displayed(id)?.body)?.userItemId)

/** Null when unproven; the computer's own login has no saved account id. */
function accountOf(launch: AgentSessionLaunchedAccount | undefined): string | null {
  return launch?.route === 'system'
    ? 'system'
    : launch?.route === 'unknown'
      ? null
      : (launch?.accountId ?? null)
}

/** The first free note for the stopped turn, unless its move is already recorded. */
function freeNote(state: JournalSqlStatusContext, stoppedTurnId: string, settled: boolean) {
  const base = automaticSwitchNoteClientMessageId(stoppedTurnId)
  const written: string[] = []
  let noteId: string | undefined
  for (let hop = 0; hop <= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT + 1; hop++) {
    const name = hop ? `${base}:${hop}` : base
    const row = state.displayed(agentJournalSubmissionKey(name))
    if (!row) {
      noteId ??= name
    } else if (row.body.kind === 'status' && readAutomaticSwitchMove(row.itemId, row.body.text)) {
      if (settled || row.turnScope?.kind === 'turn') {
        return null
      }
      written.push(row.body.text)
    }
  }
  return noteId === undefined ? null : { noteId, written }
}

/** Compares the account that ran `through`, or the newest turn that worked, with the account of
 *  the last earlier turn that worked. An account stop between them makes it a move. */
export function readJournalAccountMove(
  scope: JournalSqlScope,
  through?: string
): JournalAccountMove | null {
  const state = new JournalSqlStatusContext(scope)
  const turns = requestedTurns(state, through)
  const at = turns.findIndex((id) => worked(state, id))
  const turnItemId = turns[at]
  const earlier = turns.slice(at + 1)
  const end = earlier.findIndex((id) => worked(state, id))
  if (turnItemId === undefined || (end === -1 && turns.length === MAX_TURNS)) {
    return null
  }
  // With no earlier work the chat's oldest turn stands in: its first message can meet the limit.
  const between = end === -1 ? earlier : earlier.slice(0, end + 1)
  const last = between.at(-1)
  const from = last && state.itemLaunchAccount(last)
  const to = state.itemLaunchAccount(turnItemId)
  if (!from || !to?.accountId || !accountOf(from) || accountOf(to) !== to.accountId) {
    return null
  }
  if (accountOf(from) === to.accountId) {
    return null
  }
  const stoppedTurnIds = between.filter((id) => stoppedByAccount(state, id))
  // The line belongs to the newest stopped request somebody sent, else to the first stop.
  const request =
    stoppedTurnIds.find(
      (id) => !openedItself(state, id) && !hostUsageLimitContinueTag(openedBy(state, id))
    ) ?? stoppedTurnIds.at(-1)
  const note = request && freeNote(state, request, through !== turnItemId)
  if (!note) {
    return null
  }
  return {
    ...note,
    turnItemId,
    messageId: openedBy(state, turnItemId)?.clientMessageId,
    accountId: to.accountId,
    fromFence: from.fence,
    stoppedTurnIds,
    signedOutId:
      turnSignedOut(state, stoppedTurnIds[0]!, 0)?.noSubscription === false
        ? state.itemLaunchAccount(stoppedTurnIds[0]!)?.accountId
        : undefined
  }
}
