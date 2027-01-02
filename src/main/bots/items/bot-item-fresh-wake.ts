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
const FRESH_WAKE_OBSERVE_DELAY_MS = 1_000
const FRESH_WAKE_MAX_OBSERVE_CYCLES = 20
const FRESH_WAKE_RETRY_BASE_MS = 5_000
const FRESH_WAKE_RETRY_MAX_MS = 60_000
const FRESH_WAKE_MAX_RETRIES = 5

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
  messageId: string,
  signal: AbortSignal
) => Promise<FreshWakeSubmissionLookup>
type FreshWakeReceiptParams = {
  callerFingerprint: string
  requestId: string
  method: string
  payloadHash: string
}
type FreshWakeRetryState = { attempts: number; timer: ReturnType<typeof setTimeout> | null }
type FreshWakeDbState = {
  inFlight: Set<string>
  livePending: Map<string, string>
  observers: Map<string, () => void>
  retries: Map<string, FreshWakeRetryState>
  disposed: boolean
}

const statesByDb = new WeakMap<object, FreshWakeDbState>()
const statesByHost = new WeakMap<object, Set<FreshWakeDbState>>()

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

function disposeState(state: FreshWakeDbState): void {
  state.disposed = true
  for (const cancel of state.observers.values()) {
    cancel()
  }
  state.observers.clear()
  for (const entry of state.retries.values()) {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
    }
  }
  state.retries.clear()
  state.livePending.clear()
  state.inFlight.clear()
}

/** Cancels active background handover observers and retry timers for a runtime host or DB. */
export function disposeFreshItemWakes(hostOrDb: object): void {
  const byDb = statesByDb.get(hostOrDb)
  if (byDb) {
    disposeState(byDb)
  }
  const linked = statesByHost.get(hostOrDb)
  if (linked) {
    for (const state of linked) {
      disposeState(state)
    }
    linked.clear()
  }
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
  readSubmission: ReadFreshWakeSubmission,
  signal: AbortSignal
): Promise<FreshWakeSubmissionLookup> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return readSubmission(sessionId, messageId)
  }
  try {
    const settled = await host.waitForSendSettlement(sessionId, messageId, {
      until: 'handed-over',
      budgetMs: FRESH_WAKE_HANDOVER_WAIT_MS,
      signal
    })
    if (settled && 'submission' in settled.value) {
      return { kind: 'found', submission: settled.value.submission }
    }
  } catch {
    // Fall back to reading the durable journal submission state unless cancelled.
    if (signal.aborted) {
      return { kind: 'found', submission: { dispatchState: 'pending', handoverRecorded: true } }
    }
  }
  return readSubmission(sessionId, messageId)
}

function dbState(runtime: OrcaRuntimeService, db: FreshWakeDb): FreshWakeDbState {
  let state = statesByDb.get(db)
  if (!state) {
    state = {
      inFlight: new Set(),
      livePending: new Map(),
      observers: new Map(),
      retries: new Map(),
      disposed: false
    }
    statesByDb.set(db, state)
  }
  const host = runtime.parts?.bots?.botItems
  if (host) {
    let linked = statesByHost.get(host)
    if (!linked) {
      linked = new Set()
      statesByHost.set(host, linked)
    }
    linked.add(state)
  }
  return state
}

function cancelObserver(state: FreshWakeDbState, messageId: string): void {
  const cancel = state.observers.get(messageId)
  if (cancel) {
    state.observers.delete(messageId)
    cancel()
  }
}

function clearRetryTimer(state: FreshWakeDbState, messageId: string): void {
  const entry = state.retries.get(messageId)
  if (entry?.timer) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
}

function waitAbortableDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

type FreshWakeBackgroundHooks = {
  db: FreshWakeDb
  state: FreshWakeDbState
  receiptParams: FreshWakeReceiptParams
  eventIds: readonly number[]
  waitSub: WaitFreshWakeHandover
  markSent: (eventIds: readonly number[]) => Promise<void>
  triggerDrain: () => Promise<void>
  observeDelayMs: number
  retryBaseMs: number
}

function scheduleFreshWakeRetry(hooks: FreshWakeBackgroundHooks): void {
  const { state, receiptParams, triggerDrain, retryBaseMs } = hooks
  const messageId = receiptParams.requestId
  if (state.disposed) {
    return
  }
  const entry = state.retries.get(messageId) ?? { attempts: 0, timer: null }
  state.retries.set(messageId, entry)
  if (entry.timer !== null || entry.attempts >= FRESH_WAKE_MAX_RETRIES) {
    return
  }
  const delay = Math.min(FRESH_WAKE_RETRY_MAX_MS, retryBaseMs * 2 ** entry.attempts)
  entry.attempts += 1
  const timer = setTimeout(() => {
    entry.timer = null
    if (!state.disposed) {
      void triggerDrain().catch((error) =>
        console.warn('[bots] fresh-context check-back retry drain failed', error)
      )
    }
  }, delay)
  timer.unref?.()
  entry.timer = timer
}

function completeFreshWakeReceipt(
  db: FreshWakeDb,
  state: FreshWakeDbState,
  receiptParams: FreshWakeReceiptParams,
  sessionId: string
): void {
  db.mutationReceipts.completeMutationReceipt({ ...receiptParams, receipt: sessionId })
  state.livePending.delete(receiptParams.requestId)
  clearRetryTimer(state, receiptParams.requestId)
  state.retries.delete(receiptParams.requestId)
  cancelObserver(state, receiptParams.requestId)
}

function discardFreshWakeReceipt(
  db: FreshWakeDb,
  state: FreshWakeDbState,
  receiptParams: FreshWakeReceiptParams
): void {
  db.mutationReceipts.discardPendingMutationReceipt(
    receiptParams.callerFingerprint,
    receiptParams.requestId
  )
  state.livePending.delete(receiptParams.requestId)
  cancelObserver(state, receiptParams.requestId)
}

/** Detached handover observer: settles the receipt and marks mail sent or schedules backoff retry. */
function ensureFreshWakeObserver(sessionId: string, hooks: FreshWakeBackgroundHooks): void {
  const { db, state, receiptParams, eventIds, waitSub, markSent, observeDelayMs } = hooks
  const messageId = receiptParams.requestId
  if (state.disposed || state.observers.has(messageId)) {
    return
  }
  const controller = new AbortController()
  const cancel = (): void => controller.abort()
  state.observers.set(messageId, cancel)

  void (async () => {
    try {
      for (let cycle = 0; cycle < FRESH_WAKE_MAX_OBSERVE_CYCLES; cycle += 1) {
        if (
          controller.signal.aborted ||
          state.disposed ||
          state.livePending.get(messageId) !== sessionId
        ) {
          return
        }
        const lookup = await waitSub(sessionId, messageId, controller.signal)
        if (
          controller.signal.aborted ||
          state.disposed ||
          state.livePending.get(messageId) !== sessionId
        ) {
          return
        }
        const verdict = classifyFreshWakeSubmission(lookup, { fromPriorProcess: false })
        if (verdict === 'sent') {
          completeFreshWakeReceipt(db, state, receiptParams, sessionId)
          await markSent(eventIds).catch((error) =>
            console.warn('[bots] could not mark fresh-context check-back mail sent', error)
          )
          return
        }
        if (verdict === 'retry') {
          discardFreshWakeReceipt(db, state, receiptParams)
          scheduleFreshWakeRetry(hooks)
          return
        }
        if (!(await waitAbortableDelay(observeDelayMs, controller.signal))) {
          return
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && !state.disposed) {
        console.warn('[bots] fresh-context check-back handover observer failed', error)
      }
    } finally {
      if (state.observers.get(messageId) === cancel) {
        state.observers.delete(messageId)
      }
    }
  })()
}

async function resolvePendingFreshWake(
  hooks: FreshWakeBackgroundHooks,
  priorSessionId: string | null,
  readSub: ReadFreshWakeSubmission
): Promise<'claimed' | 'already-sent' | 'still-pending'> {
  const { db, state, receiptParams } = hooks
  const messageId = receiptParams.requestId
  if (priorSessionId) {
    const fromPriorProcess = state.livePending.get(messageId) !== priorSessionId
    const verdict = classifyFreshWakeSubmission(await readSub(priorSessionId, messageId), {
      fromPriorProcess
    })
    if (verdict === 'sent') {
      completeFreshWakeReceipt(db, state, receiptParams, priorSessionId)
      return 'already-sent'
    }
    if (verdict === 'pending') {
      ensureFreshWakeObserver(priorSessionId, hooks)
      return 'still-pending'
    }
  }
  // Proven unwritten (missing, rejected before agent, or queued by a dead prior process): reclaim.
  discardFreshWakeReceipt(db, state, receiptParams)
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
  markMailSent?: (eventIds: readonly number[]) => Promise<void>
  triggerDrain?: () => Promise<void>
  observeDelayMs?: number
  retryBaseMs?: number
}

/** Enqueues one fresh background chat without blocking the serial mail drain on handover settlement. */
export async function sendRoutineItemWakeInFreshContext(
  input: SendFreshItemWakeInput
): Promise<boolean> {
  const { runtime, db, bot, owed, mail, messageId, isFor } = input
  const state = dbState(runtime, db)
  if (state.disposed || state.inFlight.has(messageId)) {
    return false
  }
  clearRetryTimer(state, messageId)
  const receiptParams: FreshWakeReceiptParams = {
    callerFingerprint: FRESH_WAKE_CALLER,
    requestId: messageId,
    method: FRESH_WAKE_METHOD,
    payloadHash: `${bot.id}:${owed.id}`
  }
  const readSub: ReadFreshWakeSubmission =
    input.readSubmission ?? ((sid, mid) => readDefaultFreshWakeSubmission(runtime, sid, mid))
  const waitSub: WaitFreshWakeHandover =
    input.waitForHandover ??
    ((sid, mid, signal) => waitDefaultFreshWakeHandover(sid, mid, readSub, signal))
  const hooks: FreshWakeBackgroundHooks = {
    db,
    state,
    receiptParams,
    eventIds: owed.changes.map(({ event }) => event.id),
    waitSub,
    markSent:
      input.markMailSent ??
      (async (ids) => {
        await runtime.parts?.bots?.botItems?.openedStore()?.markMailSent(ids)
      }),
    triggerDrain:
      input.triggerDrain ??
      (async () => {
        await runtime.parts?.bots?.botItems?.sendOwedMail()
      }),
    observeDelayMs: input.observeDelayMs ?? FRESH_WAKE_OBSERVE_DELAY_MS,
    retryBaseMs: input.retryBaseMs ?? FRESH_WAKE_RETRY_BASE_MS
  }

  state.inFlight.add(messageId)
  try {
    const first = db.mutationReceipts.beginMutationReceipt(receiptParams)
    if (first.disposition === 'completed') {
      state.retries.delete(messageId)
      return true
    }
    if (first.disposition === 'pending') {
      const settled = await resolvePendingFreshWake(hooks, first.row.receipt, readSub)
      if (settled !== 'claimed') {
        return settled === 'already-sent'
      }
    }
    const sessionId = randomUUID()
    db.mutationReceipts.checkpointPendingMutationReceipt({ ...receiptParams, receipt: sessionId })
    state.livePending.set(messageId, sessionId)
    const start =
      input.startConversation ??
      ((target, options) =>
        runtimeBotAutomationSessions(runtime).startConversation(target, options))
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
      if (verdict === 'sent') {
        completeFreshWakeReceipt(db, state, receiptParams, sessionId)
        return true
      }
      if (verdict === 'pending') {
        ensureFreshWakeObserver(sessionId, hooks)
      } else {
        discardFreshWakeReceipt(db, state, receiptParams)
        scheduleFreshWakeRetry(hooks)
      }
      console.warn('[bots] could not start fresh-context chat for routine item check-back', error)
      return false
    }
    // Handover settles asynchronously outside the serial mail drain so owner mail never waits.
    ensureFreshWakeObserver(sessionId, hooks)
    return false
  } finally {
    state.inFlight.delete(messageId)
  }
}
