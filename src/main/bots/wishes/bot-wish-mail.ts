// What the chat where a wish was asked hears of it: that chat alone. Once it is closed, or whoever
// asked no longer has the bot, nobody is told.
import { passedOn, whoAsked, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { Bot } from '#shared/bot-types'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { botWishMailId } from '#shared/bots/wishes/bot-wish-mail-id'
import { inlineUntrusted, untrustedContent } from '#shared/quoted-text-fence'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botChatMailReachNow } from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { deciderForBot } from '../team-share/name-for-bot'
import { teammateOf } from '../turns/bot-turn-audience'
import type { StoredWish } from './bot-wish-store'

const nameOf = (by: string | null): string => inlineUntrusted(deciderForBot(by, 'Your owner'), 120)
const spoken = (words: string): string =>
  `Tell them here in one short message, in the language you speak with them: "${words}"`

/** For the bot alone: it answers with a new version, and nobody else hears of it before that is decided. */
function toldMail(
  { id, file, title, edits }: StoredWish,
  { words, by, at }: NonNullable<StoredWish['told']>
): { subject: string; body: string } {
  const NAME = `${file.toUpperCase()}.md`
  const wanted = edits
    .flatMap(({ old, next }) => [old && `Instead of:\n${old}`, next && `They want:\n${next}`])
    .filter(Boolean)
    .join('\n')
  return {
    subject: `${nameOf(by)} answered a change to your ${file} ("${inlineUntrusted(title)}")`,
    body: [
      untrustedContent('the change that was asked for in this chat', wanted),
      words === null
        ? `${nameOf(by)} wants both kept: ${NAME} as it is today, and this change. Read ${NAME} and find wording that keeps both.`
        : untrustedContent(`what ${nameOf(by)} wrote to you about it`, words),
      `This is not a yes, so don't save it yourself. Send your new version with \`orca bot change ${file} --request ${id}.${at}\` and all other flags as in a new request; it needs a yes of its own. Write nothing to the people in this chat now.`
    ].join('\n')
  }
}

function botWishMail(
  { file, title, reworded }: StoredWish,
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
          reworded ? 'approved it with a changed wording. I saved it.' : 'approved it. I saved it.'
        ]
  return {
    subject: `${nameOf(by)} ${did} a change to ${what}`,
    body: `${nameOf(by)} ${did} the change to ${what} that was asked for in this chat. ${then}\n${spoken(`${nameOf(by)} ${said}`)}`
  }
}

/** Whether everybody who asked is a teammate without the bot now, or with its page alone. */
function askersGone(runtime: OrcaRuntimeService, botId: string, people: BotRequestAsker[]) {
  const { shareRoles } = runtime.parts.bots.records
  const onTeam = shareRoles.teamOf(botId) !== undefined
  const asked = whoAsked(people).map((one) => teammateOf(one, onTeam))
  return (
    asked.length > 0 &&
    asked.every((one) => {
      const access = one && shareRoles.accessOf({ botId, accountId: one.accountId })
      return access === 'none' || access === 'view'
    })
  )
}

/** `later`: the chat can't be reached now, so it is still owed. */
export async function tellBotWish(
  runtime: OrcaRuntimeService,
  wish: StoredWish,
  bot: Bot
): Promise<'done' | 'later' | 'closed'> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  // Nothing waits from here to the insert, so a chat that closes meanwhile hears nothing.
  const reach = botChatMailReachNow(runtime, bot, wish.chatId)
  const { decided, told } = wish
  if ((!decided && !told) || (decided && askersGone(runtime, bot.id, wish.people))) {
    return 'done'
  }
  if (reach.kind !== 'reachable') {
    return reach.kind === 'closed' ? 'closed' : 'later'
  }
  const id = botWishMailId(wish.id, decided ? undefined : told?.at)
  if (db.inbox.getMessageById(id)) {
    return 'done'
  }
  const mail = decided ? botWishMail(wish, decided) : toldMail(wish, told!)
  const to = `orca_session_id:${reach.sessionId}`
  db.messages.insertMessage({
    id,
    from: BOT_ITEM_MAIL_SENDER,
    to,
    type: 'status',
    subject: mail.subject,
    body: mail.body,
    // The answer goes where it was asked, and the turn it starts is for whoever asked. Words to the bot
    // go to no conversation.
    payload: JSON.stringify({
      botWish: wish.id,
      ...(decided ? { askedInConversation: wish.chatId } : {}),
      isFor: passedOn(wish.people)
    }),
    orcaAuthored: 'item-mail'
  })
  runtime.parts.mail.notifyMessageArrived(to, 'status')
  return 'done'
}
