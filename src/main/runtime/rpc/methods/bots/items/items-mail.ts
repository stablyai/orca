// What one write changed on a chat's items, when that chat didn't make it: owner and other-agent changes
// send one orchestration mail to that chat (or Home Chat when it takes no mail) and show a passive chat
// note; the owner's answer mails the chat that asked instead, while it takes mail; same-bot sibling-chat
// changes only show the passive chat note without waking the bot.
import { botItemStaleDays } from '#shared/bots/bot-item-groups'
import type { BotItemMailResult } from '../../../../../bots/items/bot-item-owed-mail'
import {
  botWorkChoiceTexts,
  type BotWorkChoiceTexts
} from '#shared/bots/settings/bot-work-choice-texts'
import type { Bot } from '#shared/bot-types'
import {
  BOT_ITEM_DAY_MS,
  botItemEventId,
  isBotItemSnoozed,
  type BotItemActor
} from '#shared/bots/items/bot-items'
import { BOT_ITEM_MAIL_ID_PREFIX } from '#shared/bots/items/bot-item-note-runs'
import { nativeChatBotNoteAskedItems } from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { isAnother, whomByAccess } from '../../../../../bots/turns/bot-read-for'
import { botMailSession, botMailSessionStillCurrent } from '../../../../../bots/chats/bot-mail-chat'
import {
  ownerCommentAttachmentBody,
  type CommentUpload
} from '../../../../../bots/items/bot-item-comment-attachment-body'
import { takeAdmittedCommentClaim } from '../../../../../bots/items/bot-item-comment-admitted-claims'
import {
  claimItemMailUploads,
  claimTakenOverItemUploads,
  itemCommentUploads
} from '../../../../../bots/items/bot-item-attachment-claims'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore
} from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { agentSessionAttachmentReferences } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { BotItemNoteBy } from '#shared/bots/items/bot-item-note'
import { normalizeBotItemOwner, parseBotItemMailUids } from '#shared/bots/items/bot-item-owner'
import { appendBotItemNote, botItemNote } from '../../../../../bots/items/bot-item-chat-notes'
import {
  botItemChangeMail,
  botItemMailImages,
  botItemMailWithoutExpiredImages
} from '../../../../../bots/items/bot-items-mail-text'
import { isQuestionCheckBack } from '../../../../../bots/items/bot-item-waiting-check-back'
import type { BotItemsRemote } from '../../../../../bots/items/bot-items-ops'
import type { BotItemMail } from '../../../../../bots/items/bot-items-schema'
import {
  isBotItemChatQuestion,
  type BotItemChatQuestion
} from '../../../../../bots/items/bot-items-input'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { noteQuestionEdge } from '../../../../orchestration/db/messages/question-edges'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  actsForOwner,
  askedBy,
  distinctAskers,
  passedOn,
  whoAsked,
  type BotRequestAsker
} from '#shared/bots/access/bot-acts-for'
import { botChatTakingMail } from '../chats/chat-reach'

/** A message id from the first item event it carries. */
export function botItemMailId(eventId: number): string {
  return `${BOT_ITEM_MAIL_ID_PREFIX}${botItemEventId(eventId)}`
}

/** Who a mailed change's note names: the owner, the bot's chat that made it ('other-chat' once
 *  that chat is gone), or another agent. */
function noteBy(
  runtime: OrcaRuntimeService,
  bot: Bot,
  actor: BotItemActor | undefined
): BotItemNoteBy {
  if (actor?.kind === 'owner') {
    return 'owner'
  }
  if (actor?.kind !== 'bot') {
    return 'other-chat'
  }
  if (actor.botId !== bot.id) {
    return 'other-agent'
  }
  const items = runtime.parts.bots.botItems
  const source = items.chatSource(bot, actor.chatId, (id) => items.chatRootOf(id), null)
  const chat = items.owningChat({ chatId: actor.chatId, ownerBotId: bot.id, source })
  if (chat.gone) {
    return 'other-chat'
  }
  const home = chat.kind === 'home' ? { home: true as const } : {}
  return { kind: 'chat', chatId: chat.id, title: chat.title, ...home }
}

/** Only the asking chat acts on an answer; the item's chat stands in once that one takes no mail. */
async function mailRecipient(
  runtime: OrcaRuntimeService,
  bot: Bot,
  { askedByChatId, chatId }: BotItemMail
): Promise<{ chatId: string; sessionId: string }> {
  const asker = askedByChatId ? await botChatTakingMail(runtime, bot, askedByChatId) : null
  return askedByChatId && asker
    ? { chatId: askedByChatId, sessionId: asker.sessionId }
    : { chatId, sessionId: await botMailSession(runtime, bot, chatId) }
}

/** `mailRecipient`, with the earlier files of items this write hands to a chat that did not hold them. */
async function recipientTakingOver(
  runtime: OrcaRuntimeService,
  bot: Bot,
  owed: BotItemMail,
  items: BotItemsRemote | null
): Promise<{ chatId: string; sessionId: string; takenOver: readonly CommentUpload[] }> {
  const recipient = await mailRecipient(runtime, bot, owed)
  const takesOver =
    recipient.sessionId !== owed.chatId ||
    owed.changes.some(({ event }) => event.kind === 'reassigned')
  // A question review carries no files and must not transfer earlier uploads.
  if (!items || !takesOver || owed.changes.some(({ event }) => isQuestionCheckBack(event))) {
    return { ...recipient, takenOver: [] }
  }
  const uids = owed.changes.map(({ item }) => item.uid)
  const takenOver = await itemCommentUploads(items, uids)
  return { ...(await mailRecipient(runtime, bot, owed)), takenOver }
}

/** The first change that brings files the owner attached. */
function ownerAttachments(
  owed: BotItemMail
): { eventId: number; body: AgentJournalMessageItem } | null {
  for (const { event } of owed.changes) {
    const body = ownerCommentAttachmentBody(event)
    if (body) {
      return { eventId: event.id, body }
    }
  }
  return null
}

/** The chat whose conversation's turn asked the question the owner's comment in this write answers. */
function answerAskedIn(owed: BotItemMail): string | null {
  for (const { event } of owed.changes) {
    const asked = event.data.askedInConversation
    if (event.kind === 'commented' && event.actor.kind === 'owner' && typeof asked === 'string') {
      return asked
    }
  }
  return null
}

/** Whom the work this write wakes is for: whom an answered question was asked for, else the teammate who
 *  wrote unasked, else whom the item was made for. Undefined where Orca kept nobody. */
function mailIsFor({ changes }: BotItemMail): BotRequestAsker[] | undefined {
  const teammates = changes.flatMap(({ event: { actor } }): BotRequestAsker[] => {
    const { accountId: userId, name } = (actor.kind === 'owner' && actor.person) || {}
    return userId
      ? [
          askedBy({
            kind: 'person',
            source: 'orca',
            userId,
            name,
            workspaceId: null,
            role: 'member'
          })
        ]
      : []
  })
  const answers = changes.filter(({ event }) => typeof event.data.answers === 'string')
  const kept =
    answers.length > 0
      ? answers.map(({ event }) => event.data.askedFor)
      : teammates.length > 0
        ? [teammates]
        : changes.map(({ workIsFor }) => workIsFor)
  if (!kept.every(Array.isArray)) {
    return undefined
  }
  // The card says whose work it is, not that they wrote this.
  const people = passedOn(distinctAskers(kept.flat()))
  // A teammate's words never act as the owner's own, though the work stays the owner's.
  return teammates.length > 0 && actsForOwner(people) ? [...people, { kind: 'unknown' }] : people
}

/** Someone who may only ask, as the mail names them. Whoever opened the asking turn is kept first: the
 *  owner's own work names nobody. */
function askerNamed(
  runtime: OrcaRuntimeService,
  botId: string,
  isFor: readonly BotRequestAsker[]
): string | undefined {
  const whom = whomByAccess(runtime, botId, whoAsked(isFor).slice(0, 1))
  const name = whom.kind === 'person' && whom.name
  return isAnother(whom) ? name || 'somebody who may only ask' : undefined
}

/** The chats' async questions the owner's answers in this write settle (bot-items-owner.ts). */
function answeredChatQuestions(changes: BotItemMail['changes']): BotItemChatQuestion[] {
  return changes.flatMap(({ event }) => {
    const questions = event.data.chatQuestions
    return event.kind === 'commented' &&
      event.actor.kind === 'owner' &&
      typeof event.data.answers === 'string' &&
      Array.isArray(questions)
      ? questions.filter(isBotItemChatQuestion)
      : []
  })
}

const notedSelfEchoes = new WeakMap<object, Set<number>>()

function isSameBotSelfEcho(botId: string, changes: BotItemMail['changes']): boolean {
  return (
    changes.length > 0 &&
    changes.every(
      ({ event }) =>
        event.kind !== 'reassigned' && event.actor.kind === 'bot' && event.actor.botId === botId
    )
  )
}

function leadActor(botId: string, changes: BotItemMail['changes']): BotItemActor | undefined {
  return (
    changes.find(({ event }) => event.actor.kind === 'owner')?.event.actor ??
    changes.find(({ event }) => event.actor.kind !== 'bot' || event.actor.botId !== botId)?.event
      .actor ??
    changes[0]?.event.actor
  )
}

// A fresh outbox page shares one set of possible receipts across all chats in the same write.
const reviewReceipts = new WeakMap<number[], Set<string>>()

function recordReviewReceipt(mail: BotItemMail): void {
  const receipt = mail.reviewIds && reviewReceipts.get(mail.reviewIds)
  if (receipt) {
    for (const { item } of mail.changes) {
      receipt.add(item.uid)
    }
  }
}

function pendingItemMail(runtime: OrcaRuntimeService, batch: BotItemMail): BotItemMail | null {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const ids = batch.reviewIds
  if (!ids) {
    return db.inbox.getMessageById(botItemMailId(batch.id)) ? null : batch
  }
  let delivered = reviewReceipts.get(ids)
  if (!delivered) {
    delivered = new Set<string>()
    for (const id of ids) {
      const sent = db.inbox.getMessageById(botItemMailId(id))
      if (sent) {
        for (const uid of parseBotItemMailUids(sent.payload)) {
          delivered.add(uid)
        }
      }
    }
    reviewReceipts.set(ids, delivered)
  }
  const changes = batch.changes.filter(({ item }) => !delivered.has(item.uid))
  return changes.length ? { ...batch, id: changes[0].event.id, changes } : null
}

async function reviewMail(
  runtime: OrcaRuntimeService,
  owed: BotItemMail,
  sessionId: string,
  texts: BotWorkChoiceTexts
) {
  const reviews = owed.changes.flatMap(({ event, item }) =>
    isQuestionCheckBack(event) ? [item] : []
  )
  const views = await runtime.parts.bots.botItems.views(reviews, true)
  const questions = new Map(views.map((item) => [item.uid, item]))
  // Read authoritative rows after routing and the asynchronous link joins.
  const rows = await runtime.parts.bots.botItems
    .openedStore()
    ?.viewRows([...questions.keys()], false, undefined, false)
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === owed.ownerBotId)
  if (!rows || !bot || !botMailSessionStillCurrent(runtime, bot.id, owed.chatId, sessionId)) {
    return null
  }
  const current = new Map(rows.items.map((item) => [item.uid, item]))
  const staleDays = botItemStaleDays(bot.itemsStale)
  const now = Date.now()
  const deferred = new Set<number>()
  const changes = owed.changes.filter(({ event, item }) => {
    if (!isQuestionCheckBack(event)) {
      return true
    }
    const row = current.get(item.uid)
    if (
      row?.questionEvent !== event.data.question ||
      row.status !== 'needs_you' ||
      row.assigneeKind
    ) {
      return false
    }
    if (
      row.ownerBotId !== bot.id ||
      row.chatId !== owed.chatId ||
      bot.paused ||
      staleDays === null ||
      now - event.data.askedAt < staleDays * BOT_ITEM_DAY_MS ||
      isBotItemSnoozed(row, now)
    ) {
      deferred.add(event.id)
      return false
    }
    return true
  })
  const filtered = { ...owed, changes }
  const isFor = changes.length ? mailIsFor(filtered) : undefined
  const worksFor = isFor && askerNamed(runtime, bot.id, isFor)
  return {
    owed: filtered,
    isFor,
    mail: botItemChangeMail(changes, texts, worksFor, questions),
    result: { deferred }
  }
}

/** Handles one owed item write: mails and wakes the chat unless every change is this bot's own sibling-chat echo, and appends the passive chat note. */
export async function sendBotItemMail(
  runtime: OrcaRuntimeService,
  owed: BotItemMail
): Promise<BotItemMailResult> {
  // Settling an answered question must not tell a waiting worker its coordinator stopped before the answer's mail lands.
  const releases = answeredChatQuestions(owed.changes).map(({ sessionId }) =>
    runtime.parts.bots.holdQuestionSession(sessionId)
  )
  try {
    return await mailBotItemChanges(runtime, owed)
  } finally {
    releases.forEach((release) => release())
  }
}

async function mailBotItemChanges(
  runtime: OrcaRuntimeService,
  batch: BotItemMail
): Promise<BotItemMailResult> {
  let owed = pendingItemMail(runtime, batch)
  if (!owed) {
    return true
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (notedSelfEchoes.get(db)?.has(owed.id)) {
    return true
  }
  const review = owed.reviewIds !== undefined
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === batch.ownerBotId)
  const texts = botWorkChoiceTexts(runtime.parts.bots.records.workChoices(bot ?? null))
  const ordinaryFor = review ? undefined : mailIsFor(owed)
  const worksFor = bot && ordinaryFor && askerNamed(runtime, bot.id, ordinaryFor)
  const ordinary = review ? null : botItemChangeMail(owed.changes, texts, worksFor)
  if (!bot || (!review && !ordinary)) {
    return true
  }
  let result: BotItemMailResult = true
  const selfEcho = isSameBotSelfEcho(bot.id, owed.changes)
  // Before the recipient is chosen: a retried send settles again (skips only move forward), and no
  // await falls between the recipient check and the insert.
  for (const question of answeredChatQuestions(owed.changes)) {
    try {
      await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
      await getStructuredAgentSessionHost()?.mutations.skipAsyncQuestions(
        question.sessionId,
        question.itemId
      )
    } catch (error) {
      console.warn('[bots] could not settle an answered chat question', error)
    }
  }
  // Never opens a store: a drain only runs on one already open.
  const items = selfEcho ? null : runtime.parts.bots.botItems.openedStore()
  let { chatId, sessionId, takenOver } = await recipientTakingOver(runtime, bot, owed, items)
  if (!selfEcho) {
    const expired = new Set<string>()
    const attachment = ownerAttachments(owed)
    if (attachment || takenOver.length > 0) {
      const store = getAgentSessionAttachmentStore()
      const claim = getAgentSessionAttachmentClaimer()
      if (!store || !claim) {
        return false
      }
      const uploadIds = attachment
        ? agentSessionAttachmentReferences(store.rootDir, attachment.body)
        : new Set<string>()
      if (uploadIds.size > 0 || takenOver.length > 0) {
        // The outbox keeps the uploads until the actual recipient claims them.
        for (let attempt = 0; ; attempt++) {
          if (
            attachment &&
            uploadIds.size > 0 &&
            (attempt > 0 ||
              !items ||
              !takeAdmittedCommentClaim(items, attachment.eventId, { sessionId, uploadIds }))
          ) {
            await claimItemMailUploads(claim, store.rootDir, sessionId, attachment.body, expired)
          }
          // The chat that asked is not taking the item over.
          const from = chatId === owed.chatId ? [chatId] : []
          await claimTakenOverItemUploads(runtime.parts.bots.botItems, sessionId, takenOver, from)
          if (botMailSessionStillCurrent(runtime, bot.id, chatId, sessionId)) {
            break
          }
          const current = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id)
          if (!current) {
            return true
          }
          if (attempt === 1) {
            return false
          }
          ;({ chatId, sessionId } = await mailRecipient(runtime, current, owed))
        }
      }
    }
    const ready = review
      ? await reviewMail(runtime, owed, sessionId, texts)
      : { owed, isFor: ordinaryFor, mail: ordinary, result: true as const }
    if (!ready) {
      return false
    }
    const { mail, isFor } = ready
    if (!mail) {
      return ready.result
    }
    owed = ready.owed
    result = ready.result
    const id = botItemMailId(owed.changes[0].event.id)
    const deliveredChanges = expired.size
      ? botItemMailWithoutExpiredImages(owed.changes, expired)
      : owed.changes
    const images = botItemMailImages(deliveredChanges)
    const delivered = expired.size
      ? (botItemChangeMail(deliveredChanges, texts, worksFor) ?? mail)
      : mail
    const asker = answerAskedIn(owed)
    const itemOwner = normalizeBotItemOwner(bot.id, bot.name)
    // Only the owner's own writes clear bot memory's outside-source tag; a teammate's (`person`) does not.
    const ownerSourced = owed.changes.every(
      ({ event }) => event.actor.kind === 'owner' && !event.actor.person
    )
    const payload = JSON.stringify({
      botItems: owed.changes.map(({ event, item }) => ({
        uid: item.uid,
        number: item.number,
        eventId: botItemEventId(event.id),
        kind: event.kind
      })),
      ...(itemOwner ? { itemOwner } : {}),
      ...(ownerSourced ? { ownerSourced: true } : {}),
      // Delivered as the chat's image blocks, as chat sends a pasted image.
      ...(images.length > 0 ? { images } : {}),
      // The owner's answer to a question the item's chat asked while its thread's turn ran; the reader
      // checks it is that chat (conversation-ask-answer.ts).
      ...(asker ? { askedInConversation: asker } : {}),
      ...(isFor ? { isFor } : {})
    })
    const to = `orca_session_id:${sessionId}`
    db.messages.insertMessage({
      id,
      from: BOT_ITEM_MAIL_SENDER,
      to,
      type: 'status',
      subject: mail.subject,
      body: expired.size
        ? `${delivered.body}\n\n[Orca: Some of the owner's attachments expired before delivery.]`
        : delivered.body,
      payload,
      orcaAuthored: 'item-mail'
    })
    recordReviewReceipt(owed)
    noteQuestionEdge({ kind: 'mail', ids: [id] })
    runtime.parts.mail.notifyMessageArrived(to, 'status')
  }
  // Only mailed asks show in the chat; comments and status moves stay in the item's Activity, and
  // Orca's own automated mail (e.g. 3-day check-backs) wakes the bot without an extra chat note card.
  const actor = leadActor(bot.id, owed.changes)
  const by = actor?.kind === 'orca' ? null : noteBy(runtime, bot, actor)
  if (
    by !== null &&
    by !== 'owner' &&
    (typeof by !== 'object' || by.chatId !== runtime.parts.bots.botItems.chatRootOf(sessionId))
  ) {
    const owner = selfEcho ? null : normalizeBotItemOwner(bot.id, bot.name)
    const note = botItemNote(`m${owed.id}`, by, owed.changes, owner)
    if (note && nativeChatBotNoteAskedItems(note).length > 0) {
      const noted = await appendBotItemNote(sessionId, note)
      if (!noted && selfEcho) {
        return false
      }
    }
  }
  if (selfEcho) {
    let seen = notedSelfEchoes.get(db)
    if (!seen) {
      seen = new Set()
      notedSelfEchoes.set(db, seen)
    }
    seen.add(owed.id)
  }
  return result
}
