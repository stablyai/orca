// Optional fresh-context routing for routine Orca item check-backs so long Home Chats are not woken.
import { randomUUID } from 'node:crypto'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { Bot } from '#shared/bot-types'
import { botSystemWakeContext } from '#shared/bots/settings/bot-system-wake-policy'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { runtimeBotAutomationSessions } from '../runs/bot-automation-sessions'
import { BOT_ITEM_WAITING_CHECK_BACK_WHY } from './bot-item-waiting-check-back'
import type { BotItemMail } from './bot-items-schema'

const FRESH_WAKE_CALLER = 'orca:bot-item-fresh-wake'
const FRESH_WAKE_METHOD = 'bot.itemFreshWake'

const inFlightFreshWakes = new WeakMap<object, Set<string>>()

type FreshWakeDb = Pick<OrchestrationDb, 'mutationReceipts'>
type StartFreshConversation = ReturnType<typeof runtimeBotAutomationSessions>['startConversation']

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

/** Durable SQLite check: true once a fresh-context check-back chat was admitted for `messageId`. */
export function wasFreshItemWakeSent(db: FreshWakeDb, messageId: string): boolean {
  return db.mutationReceipts.getMutationReceipt(FRESH_WAKE_CALLER, messageId)?.state === 'completed'
}

function claimFreshWakeReceipt(
  db: FreshWakeDb,
  inFlight: Set<string>,
  receiptParams: {
    callerFingerprint: string
    requestId: string
    method: string
    payloadHash: string
  }
): 'claimed' | 'already-sent' | 'in-flight' {
  const first = db.mutationReceipts.beginMutationReceipt(receiptParams)
  if (first.disposition === 'completed') {
    return 'already-sent'
  }
  if (first.disposition === 'pending') {
    if (inFlight.has(receiptParams.requestId)) {
      return 'in-flight'
    }
    const priorSessionId = first.row.receipt
    if (priorSessionId && readAgentSessionRecordStore()?.getRecord(priorSessionId)) {
      db.mutationReceipts.completeMutationReceipt({ ...receiptParams, receipt: priorSessionId })
      return 'already-sent'
    }
    // Prior process crashed before creating a session: reclaim cleanly.
    db.mutationReceipts.discardPendingMutationReceipt(
      receiptParams.callerFingerprint,
      receiptParams.requestId
    )
    const retry = db.mutationReceipts.beginMutationReceipt(receiptParams)
    if (retry.disposition === 'completed') {
      return 'already-sent'
    }
    if (retry.disposition === 'pending') {
      return 'in-flight'
    }
  }
  return 'claimed'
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
}

/** Starts one lightweight background chat for a routine check-back digest instead of waking Home Chat. */
export async function sendRoutineItemWakeInFreshContext({
  runtime,
  db,
  bot,
  owed,
  mail,
  messageId,
  isFor,
  startConversation
}: SendFreshItemWakeInput): Promise<boolean> {
  let inFlight = inFlightFreshWakes.get(db)
  if (!inFlight) {
    inFlight = new Set()
    inFlightFreshWakes.set(db, inFlight)
  }
  const receiptParams = {
    callerFingerprint: FRESH_WAKE_CALLER,
    requestId: messageId,
    method: FRESH_WAKE_METHOD,
    payloadHash: `${bot.id}:${owed.id}`
  }
  const claim = claimFreshWakeReceipt(db, inFlight, receiptParams)
  if (claim === 'already-sent') {
    return true
  }
  if (claim === 'in-flight') {
    return false
  }
  const sessionId = randomUUID()
  inFlight.add(messageId)
  let completed = false
  const markCompleted = (): void => {
    if (completed) {
      return
    }
    db.mutationReceipts.completeMutationReceipt({ ...receiptParams, receipt: sessionId })
    completed = true
  }
  try {
    db.mutationReceipts.checkpointPendingMutationReceipt({ ...receiptParams, receipt: sessionId })
    const start =
      startConversation ??
      ((target, input) => runtimeBotAutomationSessions(runtime).startConversation(target, input))
    await start(bot, {
      sessionId,
      title: mail.subject,
      text: formatFreshContextSystemWakePrompt(mail),
      actsFor: { actsFor: isFor ? [...isFor] : [...OWNER_ACTS_FOR] },
      run: { messageId, memorySource: 'Item check-back' },
      beforeDelivery: () => {
        markCompleted()
        return true
      }
    })
    markCompleted()
    return true
  } catch (error) {
    if (completed) {
      return true
    }
    db.mutationReceipts.discardPendingMutationReceipt(FRESH_WAKE_CALLER, messageId)
    console.warn('[bots] could not start fresh-context chat for routine item check-back', error)
    return false
  } finally {
    inFlight.delete(messageId)
  }
}
