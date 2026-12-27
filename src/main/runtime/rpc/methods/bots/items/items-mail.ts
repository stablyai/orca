// What one write changed on a chat's items, when that chat didn't make it: owner and other-agent changes
// send one orchestration mail to that chat (or Home Chat when it takes no mail) and show a passive chat
// note; the owner's answer mails the chat that asked instead, while it takes mail; same-bot sibling-chat
// changes only show the passive chat note without waking the bot.
import type { Bot } from '../../../../../../shared/bot-types'
import { botItemEventId, type BotItemActor } from '../../../../../../shared/bots/items/bot-items'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../../../../../shared/bots/items/bot-item-note-runs'
import { nativeChatBotNoteAskedItems } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../../shared/bots/items/bot-item-mail-sender'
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
import type { BotItemNoteBy } from '../../../../../../shared/bots/items/bot-item-note'
import { normalizeBotItemOwner, parseBotItemMailUids } from '#shared/bots/items/bot-item-owner'
import { isQuestionCheckBack } from '#shared/bots/items/bot-item-check-back'
import { BOT_ITEM_DAY_MS } from '#shared/bots/items/bot-items'
import { botItemStaleDays } from '#shared/bots/bot-item-groups'
import { appendBotItemNote, botItemNote } from '../../../../../bots/items/bot-item-chat-notes'
import {
  botItemChangeMail,
  botItemMailImages,
  botItemMailWithoutExpiredImages
} from '../../../../../bots/items/bot-items-mail-text'
import type { BotItemsRemote } from '../../../../../bots/items/bot-items-ops'
import type { BotItemMail, BotItemMailResult } from '../../../../../bots/items/bot-items-schema'
import {
  isBotItemChatQuestion,
  type BotItemChatQuestion
} from '../../../../../bots/items/bot-items-input'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { noteQuestionEdge } from '../../../../orchestration/db/messages/question-edges'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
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
  const items = runtime.botItems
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
  if (!items || !takesOver) {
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

function itemMailContent(
  owed: BotItemMail,
  bot: Bot,
  mail: NonNullable<ReturnType<typeof botItemChangeMail>>,
  expired: Set<string>
) {
  const deliveredChanges = expired.size
    ? botItemMailWithoutExpiredImages(owed.changes, expired)
    : owed.changes
  const images = botItemMailImages(deliveredChanges)
  const delivered = expired.size ? (botItemChangeMail(deliveredChanges) ?? mail) : mail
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
    ...(asker ? { askedInConversation: asker } : {})
  })
  return {
    subject: mail.subject,
    body: expired.size
      ? `${delivered.body}\n\n[Orca: Some of the owner's attachments expired before delivery.]`
      : delivered.body,
    payload
  }
}

// The persisted payload also tells a retry which checks made it into the inbox before a crash.
function checkReceipt(queued: BotItemMail, delivered: readonly string[]): BotItemMailResult {
  const included = new Set(delivered)
  const skipped = queued.changes.flatMap(({ event, item }) =>
    included.has(item.uid) ? [] : [event.id]
  )
  return skipped.length ? { skipped } : true
}

function currentChecks(
  queued: BotItemMail,
  bot: Bot | undefined,
  latest?: Map<string, number>
): BotItemMail {
  const days = bot && !bot.paused ? botItemStaleDays(bot.itemsStale) : null
  const changes = queued.changes.filter(
    ({ event, item }) =>
      days !== null &&
      item.ownerBotId === queued.ownerBotId &&
      item.chatId === queued.chatId &&
      item.status === 'needs_you' &&
      item.assigneeKind === null &&
      item.questionEvent === event.data.questionEvent &&
      (latest ? latest.get(item.uid) : item.lastEventId) === event.id &&
      typeof event.data.quietSince === 'number' &&
      event.data.quietSince + days * BOT_ITEM_DAY_MS <= event.createdAt
  )
  return { ...queued, changes }
}

/** Handles one owed item write: mails and wakes the chat unless every change is this bot's own sibling-chat echo, and appends the passive chat note. */
export async function sendBotItemMail(
  runtime: OrcaRuntimeService,
  queued: BotItemMail
): Promise<BotItemMailResult> {
  const db = runtime.getOrchestrationDb()
  const id = botItemMailId(queued.id)
  const checking = queued.changes.every(({ event }) => isQuestionCheckBack(event))
  const saved = db.inbox.getMessageById(id)
  if (saved || notedSelfEchoes.get(db)?.has(queued.id)) {
    return checking ? checkReceipt(queued, parseBotItemMailUids(saved?.payload)) : true
  }
  const bot = runtime.bots.list().find((entry) => entry.id === queued.ownerBotId)
  if (!bot) {
    return checking ? checkReceipt(queued, []) : true
  }
  let owed = checking ? currentChecks(queued, bot) : queued
  let mail = botItemChangeMail(owed.changes)
  if (!mail) {
    return checking ? checkReceipt(queued, []) : true
  }
  const selfEcho = isSameBotSelfEcho(bot.id, owed.changes)
  // Before the recipient is chosen: a retried send settles again (skips only move forward), and no
  // await falls between the recipient check and the insert.
  for (const question of answeredChatQuestions(owed.changes)) {
    try {
      await runtime.ensureStructuredAgentSessionHost()
      await getStructuredAgentSessionHost()?.mutations.skipAsyncQuestions(
        question.sessionId,
        question.itemId
      )
    } catch (error) {
      console.warn('[bots] could not settle an answered chat question', error)
    }
  }
  // Never opens a store: a drain only runs on one already open.
  const items = selfEcho ? null : runtime.botItems.openedStore()
  // A reminder transfers no files, even when Home receives it for a closed chat.
  let { chatId, sessionId, takenOver } = await recipientTakingOver(
    runtime,
    bot,
    owed,
    checking ? null : items
  )
  if (!selfEcho) {
    const expired = new Set<string>()
    const attachment = checking ? null : ownerAttachments(owed)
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
          await claimTakenOverItemUploads(runtime.botItems, sessionId, takenOver, from)
          if (botMailSessionStillCurrent(runtime, bot.id, chatId, sessionId)) {
            break
          }
          const current = runtime.bots.list().find((entry) => entry.id === bot.id)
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
    if (checking) {
      if (!items) {
        return false
      }
      // One read after routing. A write crossing it leaves this batch queued.
      const uids = owed.changes.map(({ item }) => item.uid)
      const writes = runtime.botItems.itemWrites
      const revision = writes.itemsRevision(uids)
      const rows = await items.markFacts(bot.id, uids)
      if (!writes.itemsUnchanged(revision)) {
        return false
      }
      const current = runtime.bots.list().find((entry) => entry.id === bot.id)
      owed = currentChecks(owed, current, new Map(rows.map((row) => [row.uid, row.lastEventId])))
      mail = botItemChangeMail(owed.changes)
      if (!mail) {
        return checkReceipt(queued, [])
      }
      if (!botMailSessionStillCurrent(runtime, bot.id, chatId, sessionId)) {
        return false
      }
    }
    const to = `orca_session_id:${sessionId}`
    db.messages.insertMessage({
      id,
      from: BOT_ITEM_MAIL_SENDER,
      to,
      type: 'status',
      ...itemMailContent(owed, bot, mail, expired),
      orcaAuthored: 'item-mail'
    })
    noteQuestionEdge({ kind: 'mail', ids: [id] })
    runtime.notifyMessageArrived(to, 'status')
    if (checking) {
      return checkReceipt(
        queued,
        owed.changes.map(({ item }) => item.uid)
      )
    }
  }
  // Only mailed asks show in the chat; comments and status moves stay in the item's Activity, and
  // Orca's own automated mail (e.g. 3-day check-backs) wakes the bot without an extra chat note card.
  const actor = leadActor(bot.id, owed.changes)
  const by = actor?.kind === 'orca' ? null : noteBy(runtime, bot, actor)
  if (
    by !== null &&
    by !== 'owner' &&
    (typeof by !== 'object' || by.chatId !== runtime.botItems.chatRootOf(sessionId))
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
  return true
}
