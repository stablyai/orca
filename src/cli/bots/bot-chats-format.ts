// `orca bot chats` as text: each chat's id first (all `--chat` takes), then its title, when it was
// last active, and its last exchange, as `orca worktree ps` shows an agent's.
import { BOT_HOME_NAME } from '#shared/bots/chats/bot-home-of'
import { BOT_CHAT_ID_PREFIX, type BotChatRow } from '#shared/bots/chats/bot-chat-row'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { botAddressArgument } from '#shared/bot-roster'
import { quotePosixDoubleQuotedUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'
import { ago, oneLine } from '../workspaces/worktree-ps-format'

type BotChatsResult = RpcResultByMethod['bots.chats']
export type BotChatMetadata = Pick<
  BotChatRow,
  'id' | 'title' | 'lastActivityAt' | 'home' | 'homeOf' | 'self' | 'closed' | 'reason'
>
export type BotChatsCompactResult = { bot: string; chats: BotChatMetadata[] }

function formatChatLine(chat: BotChatMetadata, address: string, now: number): string {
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
  return [
    `${BOT_CHAT_ID_PREFIX}${chat.id}`,
    name,
    ...(active ? [`active ${active}`] : []),
    ...(chat.self ? ['(this chat)'] : []),
    ...(ownerHome && !chat.closed ? [`<- usual destination for --to ${address}`] : [])
  ].join('  ')
}

function formatChat(chat: BotChatRow, address: string, now: number): string {
  const asked = oneLine(chat.lastAsked)
  const said = oneLine(chat.lastSaid)
  return [
    formatChatLine(chat, address, now),
    ...(asked ? [`  last asked: ${asked}`] : []),
    ...(said ? [`  last said:  ${said}`] : [])
  ].join('\n')
}

export function botChatsMetadata({ bot, chats }: BotChatsResult): BotChatsCompactResult {
  return {
    bot,
    chats: chats.map((chat) => ({
      id: chat.id,
      title: chat.title,
      lastActivityAt: chat.lastActivityAt,
      home: chat.home,
      ...(chat.homeOf !== undefined ? { homeOf: chat.homeOf } : {}),
      self: chat.self,
      closed: chat.closed,
      ...(chat.reason !== undefined ? { reason: chat.reason } : {})
    }))
  }
}

export function formatBotChats(
  result: BotChatsResult,
  serverFlag?: string,
  now = Date.now()
): string {
  if (result.chats.length === 0) {
    return `${result.bot} has no chat that takes mail.`
  }
  const address = botAddressArgument(result.bot)
  return [
    ...result.chats.map((chat) => formatChat(chat, address, now)),
    [
      "Titles only help match your owner's words; if more than one chat fits, ask them which.",
      `Read a transcript: orca agent read <id>${serverFlag ? ` ${serverFlag}` : ''}; pass what follows chat:, an Orca ID, not a provider session ID.`,
      `Ask one: orca orchestration send --to ${address} --chat <id> --type question|handoff --subject '<text>'`,
      `From a group member chat, omit --chat to reach another member on this computer in that group.`
    ].join('\n')
  ].join('\n\n')
}

export function formatBotChatsCompact(result: BotChatsCompactResult, now = Date.now()): string {
  if (result.chats.length === 0) {
    return `${result.bot} has no chat that takes mail.`
  }
  const address = botAddressArgument(result.bot)
  return result.chats.map((chat) => formatChatLine(chat, address, now)).join('\n')
}

type BotChatsCloseResult = RpcResultByMethod['bots.chats.close']

const CLOSED_AS = {
  closed: 'Closed',
  'already-closed': 'Already closed',
  'tab-closed': 'Tab closed, still answers its conversation'
} as const

/** `orca bot chats close` as text: a line for each chat, then how a closed one opens again. */
export function formatBotChatsClose({ bot, chats }: BotChatsCloseResult): string {
  const lines = chats.map((chat) => {
    const title = oneLine(chat.title)
    const name = `${BOT_CHAT_ID_PREFIX}${chat.chatId}${title ? `  ${JSON.stringify(title)}` : ''}`
    return chat.status === 'refused'
      ? `Left open: ${name}  ${chat.reason}`
      : `${CLOSED_AS[chat.status]}: ${name}`
  })
  const botFlag = `--bot=${quotePosixDoubleQuotedUnlessPlain(bot)}`
  return [
    ...lines,
    ...(chats.some((chat) => chat.status === 'tab-closed')
      ? [`A chat with only its tab closed is still in Chats and in: orca bot chats ${botFlag}`]
      : []),
    ...(chats.some((chat) => chat.status === 'closed' || chat.status === 'tab-closed')
      ? [`Open one again: orca bot chats open <chat-id> ${botFlag}`]
      : [])
  ].join('\n')
}
