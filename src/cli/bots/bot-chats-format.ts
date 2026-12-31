// `orca bot chats` as text: each chat's id first (all `--chat` takes), then its title, when it was
// last active, and its last exchange, as `orca worktree ps` shows an agent's.
import { BOT_HOME_NAME } from '#shared/bots/chats/bot-home-of'
import { BOT_CHAT_ID_PREFIX, type BotChatRow } from '#shared/bots/chats/bot-chat-row'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { botAddressArgument } from '#shared/bot-roster'
import { quotePosixDoubleQuotedUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'
import { ago, oneLine } from '../workspaces/worktree-ps-format'

type BotChatsResult = RpcResultByMethod['bots.chats']

export function compactBotChats({ bot, chats }: BotChatsResult) {
  return {
    bot,
    chats: chats.map(({ id, title, lastActivityAt, home, homeOf, self, closed, reason }) => ({
      id,
      title,
      lastActivityAt,
      home,
      ...(home ? { homeOf: (homeOf ?? 'owner') === 'owner' ? 'owner' : 'teammate' } : {}),
      self,
      closed,
      reason
    }))
  }
}

export function formatCompactBotChats(
  { bot, chats }: ReturnType<typeof compactBotChats>,
  now = Date.now()
): string {
  if (chats.length === 0) {
    return `${bot} has no chat that takes mail.`
  }
  return chats
    .map((chat) => {
      const title = oneLine(chat.title)
      return [
        `${BOT_CHAT_ID_PREFIX}${chat.id}`,
        chat.closed ? 'closed' : 'open',
        chat.home ? (chat.homeOf === 'teammate' ? 'teammate home' : 'home') : null,
        chat.self ? '(this chat)' : null,
        ago(chat.lastActivityAt, now),
        title ? JSON.stringify(title) : '(untitled)'
      ]
        .filter(Boolean)
        .join('  ')
    })
    .join('\n')
}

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
      ...(ownerHome && !chat.closed ? [`<- usual destination for --to ${address}`] : [])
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
