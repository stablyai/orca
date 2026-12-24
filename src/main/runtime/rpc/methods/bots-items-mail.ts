// What one write changed on a chat's items, when that chat didn't make it: owner and other-agent changes
// send one orchestration mail to that chat (or Home Chat when it takes no mail) and show a passive chat
// note; the owner's answer mails the chat that asked instead, while it takes mail; same-bot sibling-chat
// changes only show the passive chat note without waking the bot.
import type { Bot } from '../../../../shared/bot-types'
import { botItemEventId, type BotItemActor } from '../../../../shared/bots/bot-items'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../../../shared/bots/bot-item-note-runs'
import { nativeChatBotNoteAskedItems } from '../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { BOT_ITEM_MAIL_SENDER } from '../../../../shared/bots/bot-item-mail-sender'
import { botMailSession, botMailSessionStillCurrent } from '../../../bots/bot-mail-chat'
import { ownerCommentAttachmentBody } from '../../../bots/bot-item-comment-attachment-body'
import { takeAdmittedCommentClaim } from '../../../bots/bot-item-comment-admitted-claims'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isAgentSessionAttachmentExpiredError } from '../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore,
  type AgentSessionAttachmentClaimer
} from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  agentSessionAttachmentClaimWithoutUploads,
  agentSessionAttachmentReferences
} from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import type { BotItemNoteBy } from '../../../../shared/bots/bot-item-note'
import { normalizeBotItemOwner } from '../../../../shared/bots/bot-item-owner'
import { appendBotItemNote, botItemNote } from '../../../bots/bot-item-chat-notes'
import {
  botItemChangeMail,
  botItemMailImages,
  botItemMailWithoutExpiredImages
} from '../../../bots/bot-items-mail-text'
import type { BotItemMail } from '../../../bots/bot-items-schema'
import { isBotItemChatQuestion, type BotItemChatQuestion } from '../../../bots/bot-items-input'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { noteQuestionEdge } from '../../orchestration/db/messages/question-edges'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { botChatTakingMail } from './bots-chats'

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

async function claimItemMailUploads(
  claim: AgentSessionAttachmentClaimer,
  root: string,
  sessionId: string,
  body: AgentJournalMessageItem,
  expired: Set<string>
): Promise<void> {
  let remaining = expired.size
    ? agentSessionAttachmentClaimWithoutUploads(root, body, expired)
    : body
  while (remaining.blocks.length > 0) {
    try {
      await claim(sessionId, remaining)
      return
    } catch (error) {
      if (!isAgentSessionAttachmentExpiredError(error)) {
        throw error
      }
      // Older mail can name files already lost. The other files still need the recipient's claim.
      const previous = expired.size
      for (const { uploadId } of error.expired) {
        expired.add(uploadId)
      }
      if (expired.size === previous) {
        throw error
      }
      remaining = agentSessionAttachmentClaimWithoutUploads(root, body, expired)
    }
  }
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

/** True when every item in `owed` still belongs to the snapshotted bot and chat. */
async function itemMailCustodyCurrent(
  runtime: OrcaRuntimeService,
  owed: BotItemMail
): Promise<boolean> {
  const store = runtime.botItems?.openedStore?.()
  if (!store?.get) {
    return true
  }
  const uids = [...new Set(owed.changes.map(({ item }) => item.uid))]
  const writes = runtime.botItems.itemWrites
  for (let attempt = 0; attempt < 2; attempt++) {
    const rev = writes?.itemsRevision(uids)
    for (const uid of uids) {
      const current = await store.get(uid)
      if (!current || current.ownerBotId !== owed.ownerBotId || current.chatId !== owed.chatId) {
        return false
      }
    }
    if (!rev || writes!.itemsUnchanged(rev)) {
      return true
    }
  }
  return false
}

/** Handles one owed item write: mails and wakes the chat unless every change is this bot's own sibling-chat echo, and appends the passive chat note. */
export async function sendBotItemMail(
  runtime: OrcaRuntimeService,
  owed: BotItemMail
): Promise<boolean> {
  const db = runtime.getOrchestrationDb()
  const id = botItemMailId(owed.id)
  if (db.getMessageById(id) || notedSelfEchoes.get(db)?.has(owed.id)) {
    return true
  }
  const mail = botItemChangeMail(owed.changes)
  const bot = runtime.bots.list().find((entry) => entry.id === owed.ownerBotId)
  // Changes with nothing to say, or a bot that's gone, owe nothing.
  if (!mail || !bot) {
    return true
  }
  const selfEcho = isSameBotSelfEcho(bot.id, owed.changes)
  // Before the recipient is chosen: a retried send settles again (skips only move forward), and no
  // await falls between the recipient check and the insert.
  for (const question of answeredChatQuestions(owed.changes)) {
    try {
      await runtime.ensureStructuredAgentSessionHost()
      await getStructuredAgentSessionHost()?.skipAsyncQuestions(question.sessionId, question.itemId)
    } catch (error) {
      console.warn('[bots] could not settle an answered chat question', error)
    }
  }
  if (!(await itemMailCustodyCurrent(runtime, owed))) {
    return false
  }
  let { chatId, sessionId } = await mailRecipient(runtime, bot, owed)
  if (!(await itemMailCustodyCurrent(runtime, owed))) {
    return false
  }
  if (!selfEcho) {
    const expired = new Set<string>()
    const comment = owed.changes.find(
      ({ event }) => ownerCommentAttachmentBody(event) !== null
    )?.event
    const attachment = comment ? ownerCommentAttachmentBody(comment) : null
    if (comment && attachment) {
      const store = getAgentSessionAttachmentStore()
      const claim = getAgentSessionAttachmentClaimer()
      if (!store || !claim) {
        return false
      }
      const uploadIds = agentSessionAttachmentReferences(store.rootDir, attachment)
      if (uploadIds.size > 0) {
        // Never opens a store: a drain only runs on one already open.
        const items = runtime.botItems.openedStore()
        // The outbox keeps the uploads until the actual recipient claims them.
        for (let attempt = 0; ; attempt++) {
          if (
            attempt > 0 ||
            !items ||
            !takeAdmittedCommentClaim(items, comment.id, { sessionId, uploadIds })
          ) {
            await claimItemMailUploads(claim, store.rootDir, sessionId, attachment, expired)
          }
          if (!(await itemMailCustodyCurrent(runtime, owed))) {
            return false
          }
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
    const to = `orca_session_id:${sessionId}`
    db.insertMessage({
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
    noteQuestionEdge({ kind: 'mail', ids: [id] })
    runtime.notifyMessageArrived(to, 'status')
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
