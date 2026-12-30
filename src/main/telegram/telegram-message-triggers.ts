// What a Telegram group message is to automations: its refs, who and where, and the owner's membership.
import { botTelegramBots, type Bot } from '#shared/bot-types'
import { normalizeTelegramUsername } from '#shared/connector-bot-telegram-contract'
import {
  LocalPlaceRefusedError,
  NoSuchLocalPlaceError,
  type LocalChatActionRuntime
} from '../local-connectors/chat-actions'
import type { LocalTriggerRef, LocalTriggerRole } from '../local-connectors/message-trigger-refs'
import {
  startHeardMessageRuns,
  type LocalMessageTriggers
} from '../local-connectors/message-triggers'
import { canIncludeLocalGroupAttachments } from '../local-connectors/sender-role'
import {
  formatTelegramChatRef,
  formatTelegramMessageRef,
  formatTelegramWorkspaceRef,
  readTelegramRef,
  resolveTelegramHost,
  telegramLinkProblem,
  type TelegramActionHost
} from './telegram-action-refs'
import {
  displayNameOf,
  getRealReply,
  isBotAddressed,
  telegramGroupBinding,
  type TelegramBotRef
} from './telegram-addressing'
import {
  TelegramApiError,
  type TelegramChat,
  type TelegramChatMember,
  type TelegramMessage
} from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { listTelegramAttachments, telegramFileLines } from './telegram-media'
import type { TelegramStateStore } from './telegram-state-store'

/** A person's group message the bot was not asked with. */
export type TelegramUnaskedMessage = {
  botRef: TelegramBotRef
  bot: Bot
  message: TelegramMessage
  text: string
  /** The forum topic it is in; General and plain groups have none. */
  topicId: number | undefined
}

/** A topic by its first message, whose id is the topic's. */
const topicRef = (botId: string, chatId: number, topicId: number): string =>
  formatTelegramMessageRef(botId, chatId, topicId, topicId)

export const isInGroup = ({ status, is_member }: TelegramChatMember): boolean =>
  ['creator', 'administrator', 'member'].includes(status) ||
  (status === 'restricted' && is_member === true)

export async function isGroupMember(
  client: TelegramBotApiClient,
  chatId: number,
  userId: string
): Promise<boolean> {
  try {
    return isInGroup(await client.getChatMember(chatId, Number(userId), AbortSignal.timeout(5_000)))
  } catch (error) {
    const status = error instanceof TelegramApiError ? error.httpStatus : 0
    // Without an answer the message is tried again, holding up the ones after it; a refusal stays.
    if (!(error instanceof TelegramApiError) || status < 400 || status === 429 || status >= 500) {
      throw error
    }
    // Someone who was never in a small group, then a supergroup.
    if (!/member not found|PARTICIPANT_ID_INVALID/.test(error.message)) {
      console.warn('[telegram] no automation run, the owner check was refused:', error.message)
    }
    return false
  }
}

export async function startTelegramMessageRuns(
  deps: {
    triggers: LocalMessageTriggers
    client: TelegramBotApiClient
    stateStore: TelegramStateStore
    hasChat: (externalId: string) => boolean
    now: () => number
  },
  { botRef, bot, message, text, topicId }: TelegramUnaskedMessage
): Promise<void> {
  const { telegramBotId: botId, ownerUserId } = botRef
  const { chat, from, message_id: messageId } = message
  const files = listTelegramAttachments(message)
  if (
    !from ||
    !ownerUserId ||
    // A channel's or an anonymous admin's post, not a person's.
    message.sender_chat ||
    getRealReply(message) ||
    botTelegramBots(bot).some((each) =>
      isBotAddressed(message, each.telegramBotId, each.botUsername)
    ) ||
    (!text && files.length === 0)
  ) {
    return
  }
  // A reply chain in a topic too: a run that took the whole topic would answer everything said there.
  const { externalId, thread } = telegramGroupBinding(
    botId,
    bot.id,
    message,
    topicId,
    null,
    deps.now(),
    true
  )
  const messageRef = formatTelegramMessageRef(botId, chat.id, messageId, topicId)
  const mayAsk = canIncludeLocalGroupAttachments(
    bot,
    'telegram',
    botId,
    ownerUserId,
    String(chat.id),
    String(from.id)
  )
  await startHeardMessageRuns(
    deps.triggers,
    bot,
    {
      source: 'telegram',
      placeRefs: [
        ...deps.stateStore.chatIds(botId, chat.id).map((id) => formatTelegramChatRef(botId, id)),
        formatTelegramWorkspaceRef(botId)
      ],
      ...(topicId === undefined ? {} : { topicRef: topicRef(botId, chat.id, topicId) }),
      authorId: String(from.id),
      authorRef: String(from.id),
      key: `${chat.id}:${messageId}`,
      threadRef: messageRef,
      messageRef,
      externalId,
      occurredAt: message.date * 1000,
      text,
      files: telegramFileLines(files, mayAsk ? messageRef : null)
    },
    {
      ownerIsInGroup: async () =>
        String(from.id) === ownerUserId || (await isGroupMember(deps.client, chat.id, ownerUserId)),
      names: async () => ({
        actor: displayNameOf(from),
        ...(chat.title ? { place: chat.title } : {})
      }),
      threadHasChat: () => deps.hasChat(externalId),
      openThread: () =>
        void deps.stateStore
          .bindThread(botId, { ...thread, openedByRun: true })
          .catch(() => undefined)
    }
  )
}

const NO_ANSWER = "Telegram didn't answer. Try again in a moment."

/** Null for a chat the bot isn't in, undefined when Telegram gave no answer about it. */
const chatOf = (
  client: TelegramBotApiClient,
  chatId: number
): Promise<TelegramChat | null | undefined> =>
  client
    .getChat(chatId)
    .catch((error: unknown) =>
      error instanceof TelegramApiError && (error.httpStatus === 400 || error.httpStatus === 403)
        ? null
        : undefined
    )

type Link = { id: string; client: TelegramBotApiClient }

function onlyMatch(found: readonly LocalTriggerRef[], written: string, none: string) {
  const unique = [...new Map(found.map((each) => [each.value, each])).values()]
  if (unique.length > 1) {
    const list = unique.map(({ value, name }) => `  ${value}  ${name ?? ''}`).join('\n')
    throw new Error(`"${written}" matches more than one in Telegram. Choose one:\n${list}`)
  }
  if (!unique[0]) {
    throw none === NO_ANSWER ? new Error(none) : new NoSuchLocalPlaceError(none)
  }
  return unique[0]
}

function personRef(host: TelegramActionHost, links: readonly Link[], written: string) {
  const handle = normalizeTelegramUsername(written).toLowerCase()
  const name = written.toLowerCase()
  // No rule starts on another bot's message.
  const people = links.flatMap(({ id }) => host.stateStore.listPeople(id).filter((p) => !p.app))
  return onlyMatch(
    people
      .filter(
        (p) =>
          p.userId === written ||
          (handle !== '' && p.username?.toLowerCase() === handle) ||
          p.name.toLowerCase() === name
      )
      .map((p) => ({ value: p.userId, name: p.name })),
    written,
    `No one the bot has seen in Telegram matches "${written}". They must write in a group it is in, or to it, first.`
  )
}

async function groupRef(
  host: TelegramActionHost,
  bot: Bot,
  links: readonly Link[],
  written: string
) {
  const groups = await Promise.all(
    links.flatMap(({ id, client }) =>
      host.stateStore.listGroupChats(id).map(async (chatId) => {
        const chat = await chatOf(client, chatId)
        return { id, value: formatTelegramChatRef(id, chatId), name: chat?.title, chat }
      })
    )
  )
  const unanswered = groups.filter(({ chat }) => chat === undefined)
  const found = onlyMatch(
    groups.filter(({ name }) => name?.toLowerCase() === written.toLowerCase()),
    written,
    unanswered.length > 0
      ? NO_ANSWER
      : `No Telegram group the bot has seen is called "${written}". Add the bot to it, send a message there, then try again.`
  )
  // One of them may have the same name. A dead connection never answers, and hears nothing.
  if (unanswered.some(({ id }) => !telegramLinkProblem(host, bot, id)?.dead)) {
    throw new Error(NO_ANSWER)
  }
  return found
}

const linksOf = (host: TelegramActionHost, bot: Bot): Link[] =>
  botTelegramBots(bot).flatMap(({ telegramBotId: id }) => {
    const client = host.getClient(id)
    return client && host.getCredential(id)?.botId === bot.id ? [{ id, client }] : []
  })

// A message link in a private group's topic: t.me/c/<group>/<topic>/<message>, or <message>?thread=<topic>.
const TOPIC_LINK =
  /^(?:https:\/\/)?t\.me\/c\/(\d+)\/(?:(\d+)\/\d+(?:\?single)?|\d+\?(?:single&)?thread=(\d+)(?:&single)?)$/

async function topicOf(
  host: TelegramActionHost,
  links: readonly Link[],
  written: string
): Promise<LocalTriggerRef> {
  const [, linkGroup, topic, threadParam] = TOPIC_LINK.exec(written) ?? []
  const ref = readTelegramRef(host, written)
  const chatId = linkGroup ? Number(`-100${linkGroup}`) : ref?.kind === 'message' ? ref.chatId : 0
  const topicId = Number(topic ?? threadParam ?? (ref?.kind === 'message' && ref.threadId))
  if (!(topicId > 1)) {
    throw new Error(
      `subject= takes one topic of a private Telegram group, by a link copied from a message in it (https://t.me/c/...), not "${written}". A public group's link (https://t.me/<name>/...) doesn't work. Leave subject= out for the General topic.`
    )
  }
  const chats = await Promise.all(
    links
      .filter(({ id }) => !ref || ref.telegramBotId === id)
      .map(async ({ id, client }) => ({ id, chat: await chatOf(client, chatId) }))
  )
  return onlyMatch(
    chats.flatMap(({ id, chat }) =>
      chat?.is_forum ? [{ value: topicRef(id, chatId, topicId), name: chat.title }] : []
    ),
    written,
    chats.some(({ chat }) => chat === undefined)
      ? NO_ANSWER
      : `The bot is in no Telegram group with topics that "${written}" belongs to.`
  )
}

/** A group, topic or person of a rule, by name, link or ref, as its ref or user id. */
export async function telegramTriggerRef(
  runtime: LocalChatActionRuntime,
  bot: Bot,
  role: LocalTriggerRole,
  raw: string
): Promise<LocalTriggerRef> {
  const written = raw.trim()
  const host = await resolveTelegramHost(runtime)
  if (!host) {
    throw new Error("Telegram isn't running on this computer. Try again in a moment.")
  }
  const links = linksOf(host, bot)
  if (role === 'person') {
    return personRef(host, links, written)
  }
  if (role === 'subject') {
    return await topicOf(host, links, written)
  }
  if (!written.startsWith('telegram:')) {
    return await groupRef(host, bot, links, written)
  }
  const ref = readTelegramRef(host, written)
  const link = links.find(({ id }) => id === ref?.telegramBotId)
  const noGroup = `"${written}" is in none of this bot's Telegram connections. Name a group by its name or ref (telegram:<bot>:<chat>).`
  if (!link || !ref || ref.kind === 'message' || ref.kind === 'left') {
    throw new Error(noGroup)
  }
  if (ref.kind === 'workspace') {
    return { value: written }
  }
  const chat = await chatOf(link.client, ref.chatId)
  if (chat === null) {
    throw new LocalPlaceRefusedError(
      `Telegram can't find the group of "${written}", or the bot isn't in it.`
    )
  }
  if (!chat) {
    throw new Error(NO_ANSWER)
  }
  if (chat.type !== 'group' && chat.type !== 'supergroup') {
    throw new Error(noGroup)
  }
  return { value: written, ...(chat.title ? { name: chat.title } : {}) }
}

/** Telegram tells the bot's setting but not what each group applies, so this only warns. */
export async function telegramHearingNote(
  runtime: LocalChatActionRuntime,
  bot: Bot,
  places: readonly string[]
): Promise<string | null> {
  const host = await resolveTelegramHost(runtime)
  const links = host ? linksOf(host, bot) : []
  // A rule listens through one connection: the one its places name, or the only one.
  const [first] = places
  const link = first ? links.find(({ id }) => first.startsWith(`telegram:${id}:`)) : links[0]
  // The rule is saved already: a slow answer must not hold its reply back.
  const signal = AbortSignal.timeout(2_000)
  const me = await link?.client.getMe(signal)
  if (!link || me?.can_read_all_group_messages !== false) {
    return null
  }
  const statuses = await Promise.all(
    places.map(async (place) => {
      const ref = host && readTelegramRef(host, place)
      return ref?.kind === 'chat' || ref?.kind === 'message'
        ? await link.client.getChatMember(ref.chatId, Number(link.id), signal).then(
            ({ status }) => status,
            () => undefined
          )
        : undefined
    })
  )
  return places.length > 0 && statuses.every((status) => status === 'administrator')
    ? null
    : `Telegram may hide messages that don't mention @${me.username} from it: its Group Privacy is on. For this to start, your owner turns that off in @BotFather (/setprivacy, choose the bot, Disable), then removes the bot from the group and adds it again; or makes it an admin of the group.`
}
