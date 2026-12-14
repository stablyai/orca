/** A follow-up into a chat whose agent still holds an earlier full worker preamble gets the short
 *  form (#45461). Orca sends it only when it can tell that context is unchanged; anything else, or
 *  anything it cannot read, sends the full preamble again. */

import { createHash } from 'node:crypto'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { JournalSqlReads } from '../../../../native-chat/agent-session-journal/journal-sql-reads-types'
import { sameJournalCursor } from '../../../../native-chat/agent-session-journal/replay/journal-cursor'
import type { StructuredAgentSessionObservedWork } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-observed-work'
import { agentSessionInstructionsContext } from '../../../agent-session/records/agent-session-instructions-receipt'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  buildDispatchPreamble,
  buildHeldDispatchPreamble,
  type PreambleParams
} from './worker-dispatch-preamble'

/** Agents whose own compaction Orca writes to the journal as a `compaction` row: Claude's
 *  `compact_boundary` and Codex's `thread/compacted`. ACP agents (Cursor, OpenCode, Antigravity and
 *  others) write no such row for a compaction they start themselves, so it would go unseen here.
 *  Pi writes one since #57104; it can join once that is tested with this check. */
const AGENTS_WITH_RECORDED_COMPACTION: ReadonlySet<string> = new Set(['claude', 'codex'])

export type HeldPreambleHost = {
  journalReads: (sessionId: string) => Promise<Pick<JournalSqlReads, 'operationWindow' | 'cursor'>>
  currentWorkAtRest: (
    sessionId: string
  ) => Promise<Pick<
    StructuredAgentSessionObservedWork,
    'working' | 'hasActionablePrompt' | 'cursor'
  > | null>
  deps: { store: Pick<StructuredAgentSessionHost['deps']['store'], 'getRecord'> }
}

/** A full preamble a chat holds: the send that carried it, the agent context then, and its rules. */
type HeldPreamble = {
  /** `agentSessionInstructionsContext` of the session's record when it was sent. */
  context: string
  operationId: string
  /** Fingerprint of the preamble's rules (`preambleRulesKey`), so a follow-up whose rules differ gets them. */
  rules: string
}

/** What one Dispatch's send into a chat carried. */
type DispatchSendReceipt = {
  sessionId: string
  /** The send, and whether it carried the short form: a repeat of that send must carry the same
   *  text, or the host refuses it as another operation under the same ID. */
  operationId: string
  short: boolean
  /** The full preamble the chat holds once the agent takes this send; absent when Orca could not tell. */
  holds?: HeldPreamble
}

/** Kept in memory, per Dispatch, oldest dropped first. After an Orca restart the next follow-up
 *  sends the full preamble once, which is always safe. */
const RECEIPT_LIMIT = 500
const receiptsByDb = new WeakMap<OrchestrationDb, Map<string, DispatchSendReceipt>>()

function receipts(db: OrchestrationDb): Map<string, DispatchSendReceipt> {
  let kept = receiptsByDb.get(db)
  if (!kept) {
    kept = new Map()
    receiptsByDb.set(db, kept)
  }
  return kept
}

function keepReceipt(db: OrchestrationDb, dispatchId: string, receipt: DispatchSendReceipt): void {
  const kept = receipts(db)
  kept.delete(dispatchId)
  kept.set(dispatchId, receipt)
  if (kept.size > RECEIPT_LIMIT) {
    const oldest = kept.keys().next()
    if (!oldest.done) {
      kept.delete(oldest.value)
    }
  }
}

/** The full preamble's text with this Dispatch's own IDs, coordinator and task left out: what a
 *  worker holding it was told, so a follow-up whose rules differ (sub-dispatch, CLI name, sandbox
 *  lines, another Orca version) gets them in full. */
function preambleRulesKey(params: PreambleParams): string {
  const rules = buildDispatchPreamble({
    ...params,
    taskId: 'task',
    dispatchId: 'dispatch',
    taskSpec: '',
    coordinatorHandle: 'coordinator',
    coordinatedFrom: undefined,
    unreadMail: false
  })
  return createHash('sha256').update(rules).digest('hex').slice(0, 32)
}

/** The chat's agent is one whose compaction Orca sees, live in the runtime this send carries
 *  (no stop, restart or resume into a new process), in the conversation that took `held` (no
 *  /clear, rewind or other provider conversation). */
function sameRuntime(
  host: HeldPreambleHost,
  sessionId: string,
  fence: number,
  held: HeldPreamble
): boolean {
  const record = host.deps.store.getRecord(sessionId)
  // A stopped agent starts again to take the send, and a start may open a new conversation.
  return (
    !!record &&
    AGENTS_WITH_RECORDED_COMPACTION.has(record.provider) &&
    record.lease.claimStatus === 'live' &&
    record.lease.runtimeFence === fence &&
    agentSessionInstructionsContext(record) === held.context
  )
}

/** The full preamble the Dispatch this one follows left in this session, if the session still holds
 *  it: same rules, `sameRuntime`, the agent took that send in this runtime with no compaction or
 *  /clear after it, and an idle chat (a busy one holds the send as a card for later) read at the
 *  same journal position. */
async function heldDispatchPreamble(args: {
  db: OrchestrationDb
  host: HeldPreambleHost
  dispatchId: string
  sessionId: string
  fence: number
  rules: string
}): Promise<HeldPreamble | null> {
  const { db, host, sessionId, fence } = args
  const prior = db.getDispatchContextById(args.dispatchId)?.follow_up_of_dispatch_id
  const before = prior ? receipts(db).get(prior) : undefined
  const held = before?.sessionId === sessionId ? before.holds : undefined
  if (!held || held.rules !== args.rules || !sameRuntime(host, sessionId, fence, held)) {
    return null
  }
  const reads = await host.journalReads(sessionId)
  const { snapshot } = await reads.operationWindow({
    operationIds: [held.operationId],
    turnShape: true,
    withoutToolOutput: true
  })
  const sent = snapshot.submissions.find(
    (submission) => submission.clientMessageId === held.operationId
  )
  // The agent took it in the runtime this send goes to; a restart starts a new one, even on a resume.
  if (
    sent?.dispatchState !== 'accepted' ||
    sent.submittedSequence === undefined ||
    sent.fence !== fence
  ) {
    return null
  }
  const after = sent.submittedSequence
  // A compaction (the agent's own or a /compact that ran) or a /clear may have dropped it.
  const dropped = snapshot.items.some(
    (item) =>
      item.sequence > after &&
      item.body.kind === 'status' &&
      (item.body.presentation === 'compaction' || item.body.contextClear !== undefined)
  )
  if (dropped) {
    return null
  }
  // Read after the journal, so a turn that started while it was read counts. A busy chat queues the
  // send as a card that goes out later, after whatever its turn does.
  const work = await host.currentWorkAtRest(sessionId)
  if (!work || work.working() || work.hasActionablePrompt()) {
    return null
  }
  // Both reads must see the journal at one committed position: work.cursor is the acknowledged
  // cursor, so also check the committed head in case a compaction committed after the window read
  // before the acknowledgement updated work.cursor.
  const head = await reads.cursor()
  if (
    !sameJournalCursor(work.cursor, snapshot.cursor) ||
    !sameJournalCursor(head, snapshot.cursor)
  ) {
    return null
  }
  // Checked again after the reads, with no I/O between here and the send: a restart, stop, rewind
  // or provider switch while they ran sends the full form.
  return sameRuntime(host, sessionId, fence, held) ? held : null
}

/** The preamble for a Dispatch going into this session as `operationId` under runtime `fence`,
 *  keeping what the session will hold, so the next follow-up can tell. Kept before the send: a send
 *  the agent never takes is never `accepted`, so it vouches for nothing. The short form only saves
 *  text, so any failure here sends the full preamble rather than failing the Dispatch. */
export async function chooseSessionDispatchPreamble(args: {
  db: OrchestrationDb
  host: HeldPreambleHost | null
  dispatchId: string
  sessionId: string
  operationId: string
  fence: number
  params: PreambleParams
}): Promise<string> {
  const { db, host, dispatchId, sessionId, operationId, fence, params } = args
  if (!host) {
    return buildDispatchPreamble(params)
  }
  const kept = receipts(db).get(dispatchId)
  // A repeat of this Dispatch's send carries the same form, so the host replays it. This trusts that
  // the first attempt reached the host's ledger; no current path delivers one Dispatch twice.
  if (kept?.sessionId === sessionId && kept.operationId === operationId) {
    return kept.short ? buildHeldDispatchPreamble(params) : buildDispatchPreamble(params)
  }
  try {
    const record = host.deps.store.getRecord(sessionId)
    // Other agents never get the short form, so nothing is fingerprinted or kept for them.
    if (!record || !AGENTS_WITH_RECORDED_COMPACTION.has(record.provider)) {
      return buildDispatchPreamble(params)
    }
    const rules = preambleRulesKey(params)
    const held = await heldDispatchPreamble({ db, host, dispatchId, sessionId, fence, rules })
    keepReceipt(db, dispatchId, {
      sessionId,
      operationId,
      short: held !== null,
      holds: held ?? { context: agentSessionInstructionsContext(record), operationId, rules }
    })
    return held ? buildHeldDispatchPreamble(params) : buildDispatchPreamble(params)
  } catch (error) {
    console.warn('[orchestration] sending the full worker preamble:', error)
    keepReceipt(db, dispatchId, { sessionId, operationId, short: false })
  }
  return buildDispatchPreamble(params)
}
