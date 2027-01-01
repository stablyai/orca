// Who may make a bot leave a thread, as Orca marks each delivery: a person who can ask the
// bot, writing in that very thread.
import { DISCORD_WORKSPACE } from '#shared/connector-bot-discord-contract'
import {
  isSlackChannelThread,
  slackPlaceOfRef,
  slackThreadKeyOf,
  type SlackConversationLike
} from '#shared/connectors/slack-mirror-state'
import {
  parseLarkConversationExternalId,
  parseLarkOwnerOpenIdContainer
} from '../lark/lark-message-text'
import {
  isLocalGroupChatSource,
  type LocalGroupChatSource
} from '#shared/connectors/external-conversation-link'
import { isPluginGroupConversation } from '#shared/connectors/plugin-chat-accounts'
import { parseWeComConversationExternalId } from '#shared/connectors/wecom-addressing'
import type { LarkStateStore } from '../lark/lark-state-store'
import {
  isPrivateTelegramChatId,
  parseTelegramConversationExternalId
} from '../telegram/telegram-addressing'

export type LeaveThreadConversation = SlackConversationLike

/** The Slack channel thread a message ref (`slack:T:C:thread:ts`) is in, as `T:C:thread`; null for
 *  DMs or any other ref. */
export function slackThreadOfRef(messageRef: string | undefined): string | null {
  const place = slackPlaceOfRef(messageRef)
  return place?.threadTs && !place.channelId.startsWith('D')
    ? `${place.teamId}:${place.channelId}:${place.threadTs}`
    : null
}

type ThreadKey = Pick<LeaveThreadConversation, 'source' | 'externalId'>

/** Coordinates of a Discord guild thread (`guild:channel:thread:botKey`); null for DMs. */
export function parseDiscordGuildThread({ source, externalId }: ThreadKey) {
  if (source !== 'discord') {
    return null
  }
  const [guildId, containerId, threadId, suffix] = externalId.split(':')
  return guildId && guildId !== DISCORD_WORKSPACE && containerId && threadId && suffix
    ? { guildId, containerId, threadId }
    : null
}

/** True for a Feishu/Lark group thread (`appId:omt_...` or `appId:om_...`); false for DMs (`oc_...`, `open_id:...`). */
export function isLarkGroupThread({ source, externalId }: ThreadKey): boolean {
  const p = source === 'lark' ? parseLarkConversationExternalId(externalId) : null
  return Boolean(
    p && !p.containerId.startsWith('oc_') && parseLarkOwnerOpenIdContainer(p.containerId) === null
  )
}

/** A topic in a DM is an `omt_...` too, so only a topic saved as a group's counts. */
export function isKnownLarkGroupThread(
  key: ThreadKey,
  topics: Pick<LarkStateStore, 'findThread'> | undefined
): boolean {
  const p = isLarkGroupThread(key) ? parseLarkConversationExternalId(key.externalId) : null
  const topic = p && topics?.findThread(p.appId, { threadId: p.containerId })
  return Boolean(topic && !topic.direct)
}

/** True for a Telegram group forum topic or reply chain (never a DM or private topic). */
function isTelegramGroupThread({ source, externalId }: ThreadKey): boolean {
  const t = source === 'telegram' ? parseTelegramConversationExternalId(externalId) : null
  return Boolean(t && t.kind !== 'dm' && !isPrivateTelegramChatId(t.chatId))
}

/** Whether a chat app of this computer says a thread is a group's: only that one can be left. */
const LOCAL_GROUP_THREADS: Record<LocalGroupChatSource, (key: ThreadKey) => boolean> = {
  lark: isLarkGroupThread,
  telegram: isTelegramGroupThread,
  plugin: ({ externalId }) => isPluginGroupConversation(externalId),
  wecom: ({ externalId }) => parseWeComConversationExternalId(externalId)?.kind === 'group'
}

export const isLocalGroupThread = (key: ThreadKey): boolean =>
  isLocalGroupChatSource(key.source) && LOCAL_GROUP_THREADS[key.source](key)

const CHANNEL_KINDS: ReadonlySet<string> = new Set(['channel', 'public_channel', 'private_channel'])

/** Whether a Teams message was written in a channel, where every message is in a thread. A direct
 *  message, a group chat and a place of unknown kind have none to leave. */
export const isTeamsChannelPlace = (place: { kind: string } | undefined): boolean =>
  place !== undefined && CHANNEL_KINDS.has(place.kind)

type Asker = Parameters<typeof askedInThread>[0]

/** Whether a person who can ask the bot wrote it, in the thread `conversation` names:
 *  never another app, nor an Orca bot writing for someone, nor a DM. */
export function askedInThread(
  asker: {
    role: string
    app?: true
    via?: unknown
    messageRef?: string
    place?: { kind: string; id: string }
  },
  conversation: LeaveThreadConversation
): boolean {
  if ((asker.role !== 'owner' && asker.role !== 'member') || asker.app || asker.via) {
    return false
  }
  if (conversation.source === 'slack') {
    const threadKey = isSlackChannelThread(conversation) ? slackThreadKeyOf(conversation) : null
    return threadKey !== null && slackThreadOfRef(asker.messageRef) === threadKey
  }
  if (conversation.source === 'discord') {
    const discord = parseDiscordGuildThread(conversation)
    return (
      discord !== null &&
      asker.place?.kind === 'channel' &&
      (asker.place.id === discord.threadId || asker.place.id === discord.containerId)
    )
  }
  if (conversation.source === 'teams') {
    return isTeamsChannelPlace(asker.place)
  }
  return (
    isLocalGroupThread(conversation) &&
    (asker.place?.kind === 'group_message' ||
      (conversation.source === 'lark' && asker.place?.kind === 'channel'))
  )
}

/** A delivery's mark that its turn may leave the bot's thread: only when a person who can ask
 *  the bot there wrote every message of its batch, as Orca found when it delivered it. */
export function leaveEligibleBatch(
  link: LeaveThreadConversation & { bot?: unknown },
  head: Asker | undefined,
  later: readonly { asker?: Asker }[] = []
): { leaveEligible?: true } {
  const askers = [head, ...later.map((each) => each.asker)]
  return link.bot && askers.every((asker) => asker !== undefined && askedInThread(asker, link))
    ? { leaveEligible: true }
    : {}
}
