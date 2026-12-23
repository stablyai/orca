import { randomUUID } from 'node:crypto'
import type { Bot } from '../../../../../../shared/bot-types'
import { parseBotAddress } from '../../../../../../shared/bot-roster'
import { parseBotItemEventId } from '../../../../../../shared/bots/bot-items'
import { startBotSession } from '../../../../../bots/bot-chat-session'
import { showBotSessionTab } from '../../../../../bots/bot-session-tab-show'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botChatMailReach, botChatMailReachNow } from '../../bots-chats'
import { resolveItem } from '../../bots-items-write-support'
import type { ActingSender } from './bot-recipient'
import type { SendParamsInput } from './bot-request-send-args'
import { exposeMessage } from './mailbox-message-receipt'

export type CaseMail = { caseId: string; actionId: string; fromBotId: string }

export function caseActionReceipt(
  db: OrchestrationDb,
  caseMail: CaseMail,
  toBotId: string,
  purpose: SendParamsInput['type'],
  params: Pick<SendParamsInput, 'subject' | 'body'>
) {
  const messageId = db.getCaseAction(
    caseMail.caseId,
    caseMail.fromBotId,
    toBotId,
    caseMail.actionId
  )
  if (!messageId) {
    return undefined
  }
  const message = db.getMessageById(messageId)
  if (!message) {
    throw new OrchestrationError(
      'bot_case_mail_refused',
      `Case action already accepted as ${messageId}, but its receipt is unavailable; nothing was resent.`,
      { effectsApplied: false }
    )
  }
  if (
    message.subject !== params.subject ||
    (message.body ?? '') !== (params.body ?? '') ||
    message.type !== purpose
  ) {
    throw new OrchestrationError(
      'bot_case_action_conflict',
      `Case action ${caseMail.actionId} already names ${messageId}. Retry the same message or use a new action ID for new work.`,
      { effectsApplied: false }
    )
  }
  return { message: exposeMessage(message), caseId: caseMail.caseId, duplicate: true }
}

const opening = new WeakMap<OrchestrationDb, Map<string, Promise<string>>>()

function unavailable(caseId: string, bot: Bot, sessionId: string): never {
  throw new OrchestrationError(
    'bot_case_chat_unavailable',
    `${bot.name}'s case chat ${sessionId} for ${caseId} is closed or cannot be verified. Reconcile that case chat; no new chat or mail was made.`,
    { effectsApplied: false, caseId, botId: bot.id, sessionId }
  )
}

export function checkCaseChat(
  runtime: OrcaRuntimeService,
  caseId: string,
  bot: Bot,
  sessionId: string
): string {
  const reach = botChatMailReachNow(runtime, bot, sessionId)
  return reach.kind === 'reachable' ? reach.sessionId : unavailable(caseId, bot, sessionId)
}

// The database fixes the ID before creation; concurrent calls join the one native create.
export async function caseChat(
  runtime: OrcaRuntimeService,
  caseId: string,
  bot: Bot,
  title: string
): Promise<string> {
  const db = runtime.getOrchestrationDb()
  const id = db.getCaseChat(caseId, bot.id) ?? db.reserveCaseChat(caseId, bot.id, randomUUID())
  if (db.isCaseChatOpened(id)) {
    const reach = await botChatMailReach(runtime, bot, id)
    return reach.kind === 'reachable' ? reach.sessionId : unavailable(caseId, bot, id)
  }
  let pending = opening.get(db)
  if (!pending) {
    pending = new Map()
    opening.set(db, pending)
  }
  const inFlight = pending.get(id)
  if (inFlight) {
    return inFlight
  }
  const created = (async () => {
    await runtime.ensureStructuredAgentSessionHost()
    const reach = botChatMailReachNow(runtime, bot, id)
    if (reach.kind === 'reachable') {
      db.markCaseChatOpened(id)
      return reach.sessionId
    }
    const records = readAgentSessionRecordStore()
    // An interrupted reservation can finish only under its original id, and only with no existing record.
    if (reach.kind === 'closed' || !records || records.getRecord(id)) {
      return unavailable(caseId, bot, id)
    }
    await startBotSession(runtime, bot, {
      sessionId: id,
      background: true,
      actsFor: { actsFor: [{ kind: 'owner' }] },
      userConversationName: title,
      refuseDuringShutdown: true
    })
    const live = checkCaseChat(runtime, caseId, bot, id)
    db.markCaseChatOpened(id)
    await showBotSessionTab(runtime, bot, id).catch((error: unknown) =>
      console.warn('[bots] could not show a case chat tab', error)
    )
    return live
  })()
  pending.set(id, created)
  try {
    return await created
  } finally {
    pending.delete(id)
  }
}

export async function caseMailOf(
  runtime: OrcaRuntimeService,
  acting: ActingSender,
  params: SendParamsInput,
  to: string,
  target: Bot,
  alternate: boolean
): Promise<CaseMail | undefined> {
  if (params.actionId === undefined && params.type !== 'handoff' && params.type !== 'question') {
    return undefined
  }
  const db = runtime.getOrchestrationDb()
  const root = acting.sessionId && createChatOrcaSessionIdResolver()(acting.sessionId)
  const binding = root ? db.getCaseBinding(root) : undefined
  if (!binding && params.caseId === undefined && params.actionId === undefined) {
    return undefined
  }
  const deny = (message: string): never => {
    throw new OrchestrationError('bot_case_mail_refused', message, { effectsApplied: false })
  }
  if (!db.isCaseMailStrict()) {
    return deny(
      'Case mail is off. Ask the owner to enable it for this computer in Settings → Bots after draining Home-bound work.'
    )
  }
  const { bot, turn } = acting
  if (!bot || parseBotAddress(to) === null || alternate || !params.actionId) {
    return deny(
      'Case work must use --to bot:<name> and --action <stable action ID>, without --chat or --item. Reply to an existing message with orchestration reply.'
    )
  }
  if (binding) {
    if (binding.botId !== bot.id || (params.caseId && params.caseId !== binding.caseId)) {
      return deny('This chat belongs to another case. Nothing was sent.')
    }
    return { caseId: binding.caseId, actionId: params.actionId, fromBotId: bot.id }
  }
  if (!params.caseId || !acting.sessionId || acting.worker) {
    return deny('Start case mail from a chat belonging to the bot that owns the original item.')
  }
  const items = runtime.botItems.store()
  const item = await resolveItem(items, params.caseId)
  if (item.uid !== params.caseId || item.ownerBotId !== bot.id) {
    return deny(
      'Pass the original item UID owned by this bot, not an item number or another bot’s item.'
    )
  }
  const directive = `Dispatch case ${item.uid} to ${target.id} as ${params.actionId}`
  // The owner's identity is not consent: the opening line must name this exact action.
  const direct =
    turn.typedByOwner &&
    !turn.automationRun &&
    !turn.readBack &&
    turn.rootItemId &&
    turn.request?.split('\n', 1)[0]?.trim() === directive
  if (!direct) {
    const approvalId = params.caseApproval && parseBotItemEventId(params.caseApproval)
    const [approval] = approvalId ? await items.events(item.uid, approvalId - 1, 1) : []
    const choice = `Dispatch ${params.actionId} to ${target.id}`
    if (
      !approval ||
      approval.id !== approvalId ||
      approval.kind !== 'commented' ||
      approval.actor.kind !== 'owner' ||
      approval.actor.person ||
      typeof approval.data.answers !== 'string' ||
      approval.data.text !== choice
    ) {
      return deny(
        `The host could not verify an explicit owner dispatch. Ask on the original card with the choice "${choice}", then pass its owner answer event as --approval <eN>; or have the owner open a chat turn with "${directive}". Nothing was sent.`
      )
    }
  }
  return { caseId: item.uid, actionId: params.actionId, fromBotId: bot.id }
}
