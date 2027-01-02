/** A follow-up into a chat whose agent still holds an earlier full worker preamble gets the short
 *  form (#45461). Orca sends it only when it can tell that context is unchanged; anything else, or
 *  anything it cannot read, sends the full preamble again. */

import { createHash } from 'node:crypto'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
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
  journalReads: (
    sessionId: string
  ) => Promise<Pick<JournalSqlReads, 'sendContextRetained' | 'cursor'>>
  reads: {
    currentWorkAtRest: (
      sessionId: string
    ) => Promise<Pick<
      StructuredAgentSessionObservedWork,
      'working' | 'hasActionablePrompt' | 'cursor'
    > | null>
  }
  deps: { store: Pick<StructuredAgentSessionHost['deps']['store'], 'getRecord'> }
}

export type ChosenSessionDispatchPreambleFallback = {
  /** Committed journal cursor where the short form was proven idle and retained. */
  cursor: AgentJournalCursor
  fullText: string
  /** Whether the chat is still in the runtime and conversation that held the earlier preamble when
   *  this was chosen. A pure read of the record, so it can run inside the admission write. A stop,
   *  idle release or restart changes the record without a journal row, so `cursor` cannot see it. */
  stillHeld: () => boolean
  /** Records that admission fell back to `fullText`, so replays and later follow-ups see it. */
  replaceReceipt: () => void
}

export type ChosenSessionDispatchPreamble = {
  text: string
  /** Present only when `text` is the short form: if the atomic admission write would queue, sees
   *  the journal moved past `cursor`, or finds `stillHeld()` false, retry once with `fullText` after
   *  calling `replaceReceipt()`. */
  fallback?: ChosenSessionDispatchPreambleFallback
}

export type SessionDispatchPreamble = string | ChosenSessionDispatchPreamble

export function normalizeSessionDispatchPreamble(
  chosen: SessionDispatchPreamble
): ChosenSessionDispatchPreamble {
  return typeof chosen === 'string' ? { text: chosen } : chosen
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
  /** The exact text rendered for `operationId`, so a repeat of that send replays byte-for-byte
   *  even if volatile flags like `unreadMail` change meanwhile. */
  operationId: string
  text: string
  fallback?: ChosenSessionDispatchPreambleFallback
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
}): Promise<{ held: HeldPreamble; cursor: AgentJournalCursor } | null> {
  const { db, host, sessionId, fence } = args
  const prior = db.dispatches.getDispatchContextById(args.dispatchId)?.follow_up_of_dispatch_id
  const before = prior ? receipts(db).get(prior) : undefined
  const held = before?.sessionId === sessionId ? before.holds : undefined
  if (!held || held.rules !== args.rules || !sameRuntime(host, sessionId, fence, held)) {
    return null
  }
  const reads = await host.journalReads(sessionId)
  // Targeted read at one journal cursor: checks that `held.operationId` was accepted under `fence`
  // with no later compaction or `/clear` row, without scanning send history or non-status items.
  const check = await reads.sendContextRetained(held.operationId, fence)
  if (!check.retained) {
    return null
  }
  // Read after the journal, so a turn that started while it was read counts. A busy chat queues the
  // send as a card that goes out later, after whatever its turn does.
  const work = await host.reads.currentWorkAtRest(sessionId)
  if (!work || work.working() || work.hasActionablePrompt()) {
    return null
  }
  // Both reads must see the journal at one committed position: work.cursor is the acknowledged
  // cursor, so also check the committed head in case a compaction committed after the check read
  // before the acknowledgement updated work.cursor.
  const head = await reads.cursor()
  if (!sameJournalCursor(work.cursor, check.cursor) || !sameJournalCursor(head, check.cursor)) {
    return null
  }
  // Checked again after the reads, with no I/O between here and the send: a restart, stop, rewind
  // or provider switch while they ran sends the full form.
  return sameRuntime(host, sessionId, fence, held) ? { held, cursor: check.cursor } : null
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
}): Promise<ChosenSessionDispatchPreamble> {
  const { db, host, dispatchId, sessionId, operationId, fence, params } = args
  if (!host) {
    return { text: buildDispatchPreamble(params) }
  }
  const kept = receipts(db).get(dispatchId)
  // A repeat of this Dispatch's send carries the exact rendered text, so the host replays it.
  if (kept?.sessionId === sessionId && kept.operationId === operationId) {
    return kept.fallback ? { text: kept.text, fallback: kept.fallback } : { text: kept.text }
  }
  try {
    const record = host.deps.store.getRecord(sessionId)
    // Other agents never get the short form, so nothing is fingerprinted or kept for them.
    if (!record || !AGENTS_WITH_RECORDED_COMPACTION.has(record.provider)) {
      return { text: buildDispatchPreamble(params) }
    }
    const rules = preambleRulesKey(params)
    const matched = await heldDispatchPreamble({ db, host, dispatchId, sessionId, fence, rules })
    if (matched) {
      const text = buildHeldDispatchPreamble(params)
      const fullText = buildDispatchPreamble(params)
      const fallback: ChosenSessionDispatchPreambleFallback = {
        cursor: matched.cursor,
        fullText,
        stillHeld: () => {
          try {
            return sameRuntime(host, sessionId, fence, matched.held)
          } catch (error) {
            console.warn(
              '[orchestration] checking the chat still holds the worker preamble:',
              error
            )
            return false
          }
        },
        replaceReceipt: () => {
          let holds: HeldPreamble | undefined
          try {
            const current = host.deps.store.getRecord(sessionId)
            if (
              current &&
              AGENTS_WITH_RECORDED_COMPACTION.has(current.provider) &&
              current.lease.runtimeFence === fence
            ) {
              holds = { context: agentSessionInstructionsContext(current), operationId, rules }
            }
          } catch (error) {
            console.warn(
              '[orchestration] sending the full worker preamble without retention:',
              error
            )
          }
          keepReceipt(db, dispatchId, {
            sessionId,
            operationId,
            text: fullText,
            ...(holds ? { holds } : {})
          })
        }
      }
      keepReceipt(db, dispatchId, {
        sessionId,
        operationId,
        text,
        fallback,
        holds: matched.held
      })
      return { text, fallback }
    }
    const text = buildDispatchPreamble(params)
    keepReceipt(db, dispatchId, {
      sessionId,
      operationId,
      text,
      holds: { context: agentSessionInstructionsContext(record), operationId, rules }
    })
    return { text }
  } catch (error) {
    console.warn('[orchestration] sending the full worker preamble:', error)
    const text = buildDispatchPreamble(params)
    keepReceipt(db, dispatchId, { sessionId, operationId, text })
    return { text }
  }
}
