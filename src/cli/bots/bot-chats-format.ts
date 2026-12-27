// `orca bot chats` as text: each chat's id first (all `--chat` takes), then its title, when it was
// last active, and its last exchange, as `orca worktree ps` shows an agent's.
import { BOT_HOME_NAME } from '#shared/bots/chats/bot-home-of'
import {
  BOT_CHAT_ID_PREFIX,
  type BotChatCloseOutcome,
  type BotChatRow
} from '../../shared/bots/chats/bot-chat-row'
import { botAddressArgument } from '../../shared/bot-roster'
import { quotePosixDoubleQuotedUnlessPlain } from '../../shared/shell/launch/shell-argument-quoting'
import { ago, oneLine } from '../workspaces/worktree-ps-format'

/** `claudeAccount`: the bot's Claude account pin. A WSL chat keeps its distro's selection and a
 *  kept agent can still run on its earlier account; absent follows the host selection. */
export type BotChatsResult = { bot: string; claudeAccount?: string; chats: BotChatRow[] }

function formatChat(chat: BotChatRow, address: string, now: number): string {
  const active = ago(chat.lastActivityAt, now)
  const title = oneLine(chat.title)
  // A teammate's Home lists by its name ("Alice’s Home"); older hosts name only the owner's.
  const ownerHome = chat.home && (chat.homeOf ?? 'owner') === 'owner'
  const name = chat.closed
    ? `earlier chat, closed (takes no mail)${title ? `  ${JSON.stringify(title)}` : ''}`
    : ownerHome
      ? `Home Chat${title && title !== BOT_HOME_NAME ? `  ${JSON.stringify(title)}` : ''}`
      : title
        ? JSON.stringify(title)
        : '(untitled)'
  const asked = oneLine(chat.lastAsked)
  const said = oneLine(chat.lastSaid)
  return [
    [
      `${BOT_CHAT_ID_PREFIX}${chat.id}`,
      name,
      ...(active ? [`active ${active}`] : []),
      ...(chat.self ? ['(this chat)'] : []),
      ...(ownerHome && !chat.closed ? [`<- where --to ${address} lands`] : [])
    ].join('  '),
    ...(asked ? [`  last asked: ${asked}`] : []),
    ...(said ? [`  last said:  ${said}`] : [])
  ].join('\n')
}

export function formatBotChats(
  result: BotChatsResult,
  serverFlag?: string,
  now = Date.now()
): string {
  // Quoted, so a label with a newline cannot pass for a chat row of its own.
  const pin = result.claudeAccount
    ? [
        `Bot's Claude account pin: ${JSON.stringify(result.claudeAccount)} (a chat started with --account keeps that account)`
      ]
    : []
  if (result.chats.length === 0) {
    return [...pin, `${result.bot} has no chat that takes mail.`].join('\n\n')
  }
  const address = botAddressArgument(result.bot)
  return [
    ...pin,
    ...result.chats.map((chat) => formatChat(chat, address, now)),
    [
      "Titles only help match your owner's words; if more than one chat fits, ask them which.",
      `Read a transcript: orca agent read <id>${serverFlag ? ` ${serverFlag}` : ''}; pass what follows chat:, an Orca ID, not a provider session ID.`,
      `Ask one: orca orchestration send --to ${address} --chat <id> --type question|handoff --subject '<text>'`
    ].join('\n')
  ].join('\n\n')
}

export type BotChatsCloseResult = { bot: string; chats: BotChatCloseOutcome[] }

/** `orca bot chats close` as text: a line for each chat, then how a closed one opens again. */
export function formatBotChatsClose({ bot, chats }: BotChatsCloseResult): string {
  const lines = chats.map((chat) => {
    const title = oneLine(chat.title)
    const name = `${BOT_CHAT_ID_PREFIX}${chat.chatId}${title ? `  ${JSON.stringify(title)}` : ''}`
    return chat.status === 'refused'
      ? `Left open: ${name}  ${chat.reason}`
      : `${chat.status === 'closed' ? 'Closed' : 'Already closed'}: ${name}`
  })
  return chats.some((chat) => chat.status === 'closed')
    ? [
        ...lines,
        `Open one again: orca bot chats open <chat-id> --bot=${quotePosixDoubleQuotedUnlessPlain(bot)}`
      ].join('\n')
    : lines.join('\n')
}
