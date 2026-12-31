import { turnSignedOut } from '../continuation/journal-sql-signed-out-continue'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  automaticSwitchNoteClientMessageId,
  readAutomaticSwitchMove
} from '#shared/agent-session/journal/automatic-switch-note'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  hostUsageLimitContinueTag,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT
} from '../../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { isJournalSqlSkippedWakeTurn } from '../status/journal-sql-wake-turn'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import {
  inputForUserItem,
  matchesLimit,
  readJournalSqlTurnUsageLimit
} from '../journal-sql-status-cuts'
import { JOURNAL_TURN_WORK_KIND_SQL } from '../database/journal-submission-window-indexes'
import { hasJournalLookupIndex } from '../database/journal-sql-index-presence'

export type JournalAccountMove = {
  turnItemId: string
  clientMessageId: string
  accountId?: string
  stale: string[]
  waitingFor?: string
  fence: number
  existing?: string
  signedOutId?: string
  cutIds: string[]
  messageId: string
}

// A refused Continue can open a turn without ever doing work.
function worked(state: JournalSqlStatusContext, id: string) {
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

export function readJournalAccountMove(
  scope: JournalSqlScope,
  {
    recovering,
    messageId,
    switchedCut
  }: { recovering: boolean; messageId?: string; switchedCut?: string }
): JournalAccountMove | null {
  const state = new JournalSqlStatusContext(scope)
  const turns = state
    .select({
      kind: 'turns',
      root: true,
      floor: state.contextFloor()
    })
    [Symbol.iterator]()
  // The send names its cut, so a report in between is never a new request.
  const previousTurn = (cut: string) => {
    let item = turns.next().value?.item
    while (item && item.itemId !== cut && isJournalSqlSkippedWakeTurn(scope, item, () => true)) {
      item = turns.next().value?.item
    }
    return item
  }
  const head = turns.next().value
  if (
    !head ||
    (recovering &&
      state.select({ kind: 'users', after: head.position, maxRows: 1 })[Symbol.iterator]().next()
        .value)
  ) {
    return null
  }
  const latest = head.item
  let current = latest
  const cuts: string[] = []
  let linked: string | undefined
  // Onward refusals can point straight to the original cut. Timed retries point to the last failure.
  for (let n = 0; n < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT; n++) {
    const opener = readAgentJournalTurn(current.body)?.userItemId
    const send = inputForUserItem(state, opener)
    if (n === 0 && messageId && messageId !== send?.clientMessageId) {
      return null
    }
    const tag = hostUsageLimitContinueTag(send)
    // A person's direct send can beat the host to the same switched cut.
    const direct =
      n === 0 && send?.origin === 'client' && send.source?.kind !== 'agent' && switchedCut
    const cut = send?.continuesTurnItemId ?? (direct || undefined)
    if (
      !cut ||
      (!tag && !direct) ||
      send?.dispatchState !== 'accepted' ||
      (opener !== send.providerItemId && opener !== agentJournalSubmissionKey(send.clientMessageId))
    ) {
      break
    }
    messageId ??= send.clientMessageId
    if (linked && linked !== cut) {
      return null
    }
    linked = cut
    const limit = send.usageLimitContinuation ? {} : readJournalSqlTurnUsageLimit(state, cut)
    if (direct ? cut !== switchedCut : !limit || !matchesLimit(send, cut, limit, tag)) {
      return null
    }
    const previous = previousTurn(cut)
    if (!previous) {
      return null
    }
    cuts.push(previous.itemId)
    current = previous
    if (current.itemId === linked) {
      linked = undefined
    }
    if (worked(state, current.itemId)) {
      if (linked) {
        const parent = inputForUserItem(state, readAgentJournalTurn(current.body)?.userItemId)
        if (
          parent?.continuesTurnItemId !== linked ||
          !hostUsageLimitContinueTag(parent) ||
          parent.dispatchState !== 'accepted'
        ) {
          return null
        }
        linked = undefined
      }
      break
    }
  }
  const root = cuts.at(-1)
  if (!root || !messageId || linked) {
    return null
  }
  const from = state.itemLaunchAccount(root)
  const to = state.itemLaunchAccount(latest.itemId)
  if (
    !from ||
    from.route === 'unknown' ||
    (!from.accountId && from.route !== 'system') ||
    !to?.accountId ||
    to.route === 'unknown' ||
    to.route === 'system'
  ) {
    return null
  }
  const base = automaticSwitchNoteClientMessageId(root)
  const stale: string[] = []
  let clientMessageId = base
  let existing: string | undefined
  const running = readAgentJournalTurn(latest.body)?.state === 'running'
  const active = worked(state, latest.itemId) && from.accountId !== to.accountId
  for (const id of cuts) {
    const key = automaticSwitchNoteClientMessageId(id)
    for (let hop = 0; hop <= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT; hop++) {
      const name = hop ? `${key}:${hop}` : key
      const row = state.displayed(agentJournalSubmissionKey(name))
      if (!row) {
        continue
      }
      const move = row.body.kind === 'status' && readAutomaticSwitchMove(row.itemId, row.body.text)
      if (!move) {
        if (name === clientMessageId) {
          clientMessageId = `${base}:${hop + 1}`
        }
        continue
      }
      if (row.turnScope?.kind === 'turn') {
        return null
      }
      if (recovering && !running) {
        return null
      }
      if (name === clientMessageId && active) {
        existing = row.body.kind === 'status' ? row.body.text : undefined
      } else {
        stale.push(name)
      }
    }
  }
  return {
    turnItemId: latest.itemId,
    messageId,
    cutIds: cuts,
    signedOutId:
      turnSignedOut(state, cuts[0]!, 0)?.noSubscription === false
        ? state.itemLaunchAccount(cuts[0]!)?.accountId
        : undefined,
    fence: to.fence,
    clientMessageId,
    accountId: active ? to.accountId : undefined,
    stale,
    existing,
    waitingFor: running && !active ? messageId : undefined
  }
}
