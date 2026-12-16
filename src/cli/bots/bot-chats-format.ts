// `orca bot chats` as text: each chat's id first (all `--chat` takes), then its title, when it was
// last active, and its last exchange, as `orca worktree ps` shows an agent's.
import {
  BOT_CHAT_ID_PREFIX,
  type BotChatCloseOutcome,
  type BotChatRow
} from '../../shared/bots/bot-chat-row'
import { botAddressArgument } from '../../shared/bot-roster'
import { ago, oneLine } from '../workspaces/worktree-ps-format'

export type BotChatsResult = { bot: string; chats: BotChatRow[] }

function formatChat(chat: BotChatRow, address: string, now: number): string {
  const active = ago(chat.lastActivityAt, now)
  const title = oneLine(chat.title)
  // A teammate's Home lists by its name ("Alice’s Home"); older hosts name only the owner's.
  const ownerHome = chat.home && (chat.homeOf ?? 'owner') === 'owner'
  const name = chat.closed
    ? `earlier chat, closed (takes no mail)${title ? `  ${JSON.stringify(title)}` : ''}`
    : ownerHome
      ? 'Home Chat (current)'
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

export function formatBotChats(result: BotChatsResult, now = Date.now()): string {
  if (result.chats.length === 0) {
    return `${result.bot} has no chat that takes mail.`
  }
  const address = botAddressArgument(result.bot)
  return [
    ...result.chats.map((chat) => formatChat(chat, address, now)),
    [
      "Titles only help match your owner's words; if more than one chat fits, ask them which.",
      `Ask one: orca orchestration send --to ${address} --chat <id> --type question|handoff --subject '<text>'`
    ].join('\n')
  ].join('\n\n')
}

/** `orca bot chats close` as text: one line a chat, closed or why it was left open. */
export function formatBotChatClose(result: { bot: string; chats: BotChatCloseOutcome[] }): string {
  return result.chats
    .map((chat) => {
      const name = `${BOT_CHAT_ID_PREFIX}${chat.chatId}${chat.title ? `  ${JSON.stringify(oneLine(chat.title))}` : ''}`
      return chat.closed
        ? `${name}  ${chat.already ? 'was already closed' : 'closed'}${chat.handoverFailed ? ` — ${chat.reason ?? 'its work was not handed over to its Home Chat'}` : ''}`
        : `${name}  left open: ${chat.reason ?? 'unknown'}`
    })
    .join('\n')
}
