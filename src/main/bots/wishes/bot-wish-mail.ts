// What the chat where a wish was asked hears of it: that chat alone. Once it is closed, or whoever
// asked no longer has the bot, nobody is told.
import { passedOn, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { Bot } from '#shared/bot-types'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { botWishMailId } from '#shared/bots/wishes/bot-wish-mail-id'
import { fenceQuotedText, inlineUntrusted } from '#shared/quoted-text-fence'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botChatMailReachNow } from '../../runtime/rpc/methods/bots/chats/chat-reach'
import type { StoredWish } from './bot-wish-store'

const nameOf = (name: string | null): string => (name && inlineUntrusted(name, 120)) || 'Your owner'
const spoken = (words: string): string =>
  `Tell them here in one short message, in the language you speak with them: "${words}"`

function decidedText(
  { file, title, version }: StoredWish,
  { how, by }: NonNullable<StoredWish['decided']>
): { subject: string; body: string } {
  const what = `your ${file} ("${inlineUntrusted(title)}")`
  if (how === 'there') {
    return {
      subject: `A change to ${what} is already there`,
      body: `The change to ${what} that was asked for in this chat is already there. There is nothing left to do.\n${spoken('This is already saved.')}`
    }
  }
  const [did, then, said] =
    how === 'no'
      ? ['declined', "Don't save it another way.", "said no, so I didn't save it."]
      : [
          'approved',
          "Orca has already saved it, so don't write it yourself.",
          `approved it${version > 1 ? ' with a changed wording' : ''}. I saved it.`
        ]
  return {
    subject: `${nameOf(by)} ${did} a change to ${what}`,
    body: `${nameOf(by)} ${did} the change to ${what} that was asked for in this chat. ${then}\n${spoken(`${nameOf(by)} ${said}`)}`
  }
}

function botWishMail(wish: StoredWish): { subject: string; body: string; at: number } | null {
  const { id, file, title, told, decided } = wish
  if (decided) {
    return { ...decidedText(wish, decided), at: decided.at }
  }
  if (!told) {
    return null
  }
  const who = nameOf(told.by)
  const what = `the change to your ${file} ("${inlineUntrusted(title)}", request ${id})`
  const asks =
    told.words === null
      ? `${who} wants both: what your ${file} says now and what was asked for. Read the file and write one wording that keeps both.`
      : `${who} wrote about it:\n${fenceQuotedText(told.words)}`
  return {
    subject: `${who} wrote about a change to your ${file}`,
    body: `This is about ${what} that was asked for in this chat. ${asks}\nNothing is saved yet, and this is no yes. Send a new version of this request; if it can't be done, say so here.`,
    at: told.at
  }
}

/** Whether nobody who asked has the bot any more; someone Orca can't name may still have it. */
function askersGone(runtime: OrcaRuntimeService, botId: string, people: BotRequestAsker[]) {
  const { shareRoles } = runtime.parts.bots.records
  return (
    people.length > 0 &&
    people.every(
      (one) =>
        one.kind === 'person' &&
        one.source === 'orca' &&
        one.role !== 'owner' &&
        shareRoles.accessOf({ botId, accountId: one.userId }) === 'none'
    )
  )
}

/** False: the chat can't be reached now, so it is still owed. */
export async function tellBotWish(
  runtime: OrcaRuntimeService,
  wish: StoredWish,
  bot: Bot
): Promise<boolean> {
  const mail = botWishMail(wish)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  // Nothing waits from here to the insert, so a chat that closes meanwhile hears nothing.
  const reach = botChatMailReachNow(runtime, bot, wish.chatId)
  if (!mail || reach.kind === 'closed' || askersGone(runtime, bot.id, wish.people)) {
    return true
  }
  const id = botWishMailId(wish.id, mail.at)
  if (reach.kind === 'unavailable' || db.inbox.getMessageById(id)) {
    return reach.kind !== 'unavailable'
  }
  const to = `orca_session_id:${reach.sessionId}`
  db.messages.insertMessage({
    id,
    from: BOT_ITEM_MAIL_SENDER,
    to,
    type: 'status',
    subject: mail.subject,
    body: mail.body,
    // The answer goes where it was asked, and the turn it starts is for whoever asked.
    payload: JSON.stringify({
      botWish: wish.id,
      askedInConversation: wish.chatId,
      isFor: passedOn(wish.people)
    }),
    orcaAuthored: 'item-mail'
  })
  runtime.parts.mail.notifyMessageArrived(to, 'status')
  return true
}
