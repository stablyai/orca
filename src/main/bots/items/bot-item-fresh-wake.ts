// Optional fresh-context routing for routine Orca item check-backs so long Home Chats are not woken.
import { randomUUID } from 'node:crypto'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { Bot } from '#shared/bot-types'
import { botSystemWakeContext } from '#shared/bots/settings/bot-system-wake-policy'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { runtimeBotAutomationSessions } from '../runs/bot-automation-sessions'
import { BOT_ITEM_WAITING_CHECK_BACK_WHY } from './bot-item-waiting-check-back'
import type { BotItemMail } from './bot-items-schema'

const FRESH_WAKE_CALLER = 'orca:bot-item-fresh-wake'
const FRESH_WAKE_METHOD = 'bot.itemFreshWake'
const FRESH_WAKE_HANDOVER_WAIT_MS = 30_000

const inFlightFreshWakes = new WeakMap<object, Set<string>>()
const livePendingFreshWakes = new WeakMap<object, Map<string, string>>()

type FreshWakeDb = Pick<OrchestrationDb, 'mutationReceipts'>
type StartFreshConversation = ReturnType<typeof runtimeBotAutomationSessions>['startConversation']
type FreshWakeSubmission = Pick<
  AgentJournalSubmission,
  'dispatchState' | 'handoverRecorded' | 'handedOverAt' | 'answeredInTurn' | 'rejection'
>
type FreshWakeSubmissionLookup =
  | { kind: 'found'; submission: FreshWakeSubmission }
  | { kind: 'missing' }
  | { kind: 'unreadable' }
type ReadFreshWakeSubmission = (
  sessionId: string,
  messageId: string
) => Promise<FreshWakeSubmissionLookup>
type WaitFreshWakeHandover = (
  sessionId: string,
  messageId: string
) => Promise<FreshWakeSubmissionLookup>
type FreshWakeReceiptParams = {
  callerFingerprint: string
  requestId: string
  method: string
  payloadHash: string
}

/** True when every event in `changes` is an automated Orca 3-day Waiting check-back. */
export function isRoutineItemCheckBack(changes: BotItemMail['changes']): boolean {
  return (
    changes.length > 0 &&
    changes.every(
      ({ event }) =>
        event.kind === 'commented' &&
        event.actor.kind === 'orca' &&
        event.actor.why === BOT_ITEM_WAITING_CHECK_BACK_WHY
    )
  )
}

export function shouldRouteItemWakeToFreshContext(
  bot: Pick<Bot, 'systemWakeContext'>,
  changes: BotItemMail['changes']
): boolean {
  return botSystemWakeContext(bot.systemWakeContext) === 'new' && isRoutineItemCheckBack(changes)
}

export function formatFreshContextSystemWakePrompt(mail: {
  subject: string
  body: string
}): string {
  return [
    '[Orca: routine item check-back running in a fresh chat to keep Home Chat context compact.]',
    mail.subject,
    '',
    mail.body
  ].join('\n')
}

/** Durable SQLite check: true once a fresh-context check-back prompt reached handover (or unknown outcome). */
export function wasFreshItemWakeSent(db: FreshWakeDb, messageId: string): boolean {
  return db.mutationReceipts.getMutationReceipt(FRESH_WAKE_CALLER, messageId)?.state === 'completed'
}

/** Classifies a fresh check-back's opening submission: retry only when non-delivery is proven. */
function classifyFreshWakeSubmission(
  lookup: FreshWakeSubmissionLookup,
  { fromPriorProcess }: { fromPriorProcess: boolean }
): 'sent' | 'retry' | 'pending' {
  if (lookup.kind === 'missing') {
    return 'retry'
  }
  if (lookup.kind === 'unreadable') {
    return 'sent'
  }
  const { submission } = lookup
  if (submission.dispatchState === 'rejected' && !submission.answeredInTurn) {
    return 'retry'
  }
  if (isQueuedAgentJournalSubmission(submission)) {
    // Restart never hands over an opening prompt left queued by an earlier process.
    return fromPriorProcess ? 'retry' : 'pending'
  }
  return 'sent'
}

async function readDefaultFreshWakeSubmission(
  runtime: OrcaRuntimeService,
  sessionId: string,
  messageId: string
): Promise<FreshWakeSubmissionLookup> {
  try {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  } catch {
    return { kind: 'unreadable' }
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return { kind: 'unreadable' }
  }
  const known =
    host.deps.store.getConversation(sessionId) !== undefined ||
    readAgentSessionRecordStore()?.getRecord(sessionId) !== undefined
  if (!known) {
    return { kind: 'missing' }
  }
  try {
    const submission = await host.readJournal(sessionId, (reads) => reads.submission(messageId))
    return submission ? { kind: 'found', submission } : { kind: 'missing' }
  } catch {
    return { kind: 'unreadable' }
  }
}

async function waitDefaultFreshWakeHandover(
  sessionId: string,
  messageId: string,
  readSubmission: ReadFreshWakeSubmission
): Promise<FreshWakeSubmissionLookup> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return readSubmission(sessionId, messageId)
  }
  try {
    const settled = await host.waitForSendSettlement(sessionId, messageId, {
      until: 'handed-over',
      budgetMs: FRESH_WAKE_HANDOVER_WAIT_MS
    })
    if (settled && 'submission' in settled.value) {
      return { kind: 'found', submission: settled.value.submission }
    }
  } catch {
    // Fall back to reading the durable journal submission state.
  }
  return readSubmission(sessionId, messageId)
}

function dbTracking(db: FreshWakeDb): {
  inFlight: Set<string>
  livePending: Map<string, string>
} {
  let inFlight = inFlightFreshWakes.get(db)
  if (!inFlight) {
    inFlight = new Set()
    inFlightFreshWakes.set(db, inFlight)
  }
  let livePending = livePendingFreshWakes.get(db)
  if (!livePending) {
    livePending = new Map()
    livePendingFreshWakes.set(db, livePending)
  }
  return { inFlight, livePending }
}

async function settlePendingFreshWake(
  db: FreshWakeDb,
  livePending: Map<string, string>,
  receiptParams: FreshWakeReceiptParams,
  priorSessionId: string | null,
  readSubmission: ReadFreshWakeSubmission,
  waitHandover: WaitFreshWakeHandover
): Promise<'claimed' | 'already-sent' | 'still-pending'> {
  if (priorSessionId) {
    const fromPriorProcess = livePending.get(receiptParams.requestId) !== priorSessionId
    let verdict = classifyFreshWakeSubmission(
      await readSubmission(priorSessionId, receiptParams.requestId),
      { fromPriorProcess }
    )
    if (verdict === 'pending') {
      verdict = classifyFreshWakeSubmission(
        await waitHandover(priorSessionId, receiptParams.requestId),
        { fromPriorProcess: false }
      )
    }
    if (verdict === 'sent') {
      db.mutationReceipts.completeMutationReceipt({ ...receiptParams, receipt: priorSessionId })
      livePending.delete(receiptParams.requestId)
      return 'already-sent'
    }
    if (verdict === 'pending') {
      return 'still-pending'
    }
  }
  // Proven unwritten (missing, rejected before agent, or queued by a dead prior process): reclaim.
  db.mutationReceipts.discardPendingMutationReceipt(
    receiptParams.callerFingerprint,
    receiptParams.requestId
  )
  livePending.delete(receiptParams.requestId)
  const retry = db.mutationReceipts.beginMutationReceipt(receiptParams)
  if (retry.disposition === 'completed') {
    return 'already-sent'
  }
  return retry.disposition === 'pending' ? 'still-pending' : 'claimed'
}

type SendFreshItemWakeInput = {
  runtime: OrcaRuntimeService
  db: FreshWakeDb
  bot: Bot
  owed: BotItemMail
  mail: { subject: string; body: string }
  messageId: string
  isFor: readonly BotRequestAsker[] | undefined
  startConversation?: StartFreshConversation
  readSubmission?: ReadFreshWakeSubmission
  waitForHandover?: WaitFreshWakeHandover
}

function applyFreshWakeVerdict(
  db: FreshWakeDb,
  livePending: Map<string, string>,
  receiptParams: FreshWakeReceiptParams,
  sessionId: string,
  verdict: 'sent' | 'retry' | 'pending'
): boolean {
  if (verdict === 'sent') {
    db.mutationReceipts.completeMutationReceipt({ ...receiptParams, receipt: sessionId })
    livePending.delete(receiptParams.requestId)
    return true
  }
  if (verdict === 'retry') {
    db.mutationReceipts.discardPendingMutationReceipt(
      receiptParams.callerFingerprint,
      receiptParams.requestId
    )
    livePending.delete(receiptParams.requestId)
  }
  return false
}

/** Starts one lightweight background chat for a routine check-back digest, marking sent only after handover. */
export async function sendRoutineItemWakeInFreshContext({
  runtime,
  db,
  bot,
  owed,
  mail,
  messageId,
  isFor,
  startConversation,
  readSubmission,
  waitForHandover
}: SendFreshItemWakeInput): Promise<boolean> {
  const { inFlight, livePending } = dbTracking(db)
  if (inFlight.has(messageId)) {
    return false
  }
  const receiptParams: FreshWakeReceiptParams = {
    callerFingerprint: FRESH_WAKE_CALLER,
    requestId: messageId,
    method: FRESH_WAKE_METHOD,
    payloadHash: `${bot.id}:${owed.id}`
  }
  const readSub: ReadFreshWakeSubmission =
    readSubmission ?? ((sid, mid) => readDefaultFreshWakeSubmission(runtime, sid, mid))
  const waitSub: WaitFreshWakeHandover =
    waitForHandover ?? ((sid, mid) => waitDefaultFreshWakeHandover(sid, mid, readSub))

  inFlight.add(messageId)
  try {
    const first = db.mutationReceipts.beginMutationReceipt(receiptParams)
    if (first.disposition === 'completed') {
      return true
    }
    if (first.disposition === 'pending') {
      const settled = await settlePendingFreshWake(
        db,
        livePending,
        receiptParams,
        first.row.receipt,
        readSub,
        waitSub
      )
      if (settled !== 'claimed') {
        return settled === 'already-sent'
      }
    }
    const sessionId = randomUUID()
    db.mutationReceipts.checkpointPendingMutationReceipt({ ...receiptParams, receipt: sessionId })
    livePending.set(messageId, sessionId)
    const start =
      startConversation ??
      ((target, input) => runtimeBotAutomationSessions(runtime).startConversation(target, input))
    try {
      await start(bot, {
        sessionId,
        title: mail.subject,
        text: formatFreshContextSystemWakePrompt(mail),
        actsFor: { actsFor: isFor ? [...isFor] : [...OWNER_ACTS_FOR] },
        run: { messageId, memorySource: 'Item check-back' }
      })
    } catch (error) {
      const verdict = classifyFreshWakeSubmission(await readSub(sessionId, messageId), {
        fromPriorProcess: false
      })
      const sent = applyFreshWakeVerdict(db, livePending, receiptParams, sessionId, verdict)
      if (!sent) {
        console.warn('[bots] could not start fresh-context chat for routine item check-back', error)
      }
      return sent
    }
    const verdict = classifyFreshWakeSubmission(await waitSub(sessionId, messageId), {
      fromPriorProcess: false
    })
    return applyFreshWakeVerdict(db, livePending, receiptParams, sessionId, verdict)
  } finally {
    inFlight.delete(messageId)
  }
}
