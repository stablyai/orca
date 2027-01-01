import { parseBotAvatar, type BotMascotId } from '#shared/bot-avatar'
import type { Bot } from '#shared/bot-types'
import { wornBotOutfit, type BotAvatarOutfit } from '#shared/bots/avatars/bot-avatar-outfit'
import { botFallback } from '#shared/bots/avatars/bot-avatar-fallback'
import type { BotRowStatus } from '#shared/bots/sidebar/bot-row-status'
import { botGroupMemberBots } from '#shared/bots/groups/bot-group-roster'
import { botHostKey } from '#shared/bots/hosts/bot-host-key'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type {
  BotChatTranslate as Translate,
  BotChatTreeChat
} from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotRowLineInput } from '#shared/bots/sidebar/bot-row-line'
import type { BotOthersWork } from '#shared/bots/sharing/bot-others-work'
import type { BotSearchRange } from '#shared/bots/sidebar/bot-sidebar-search'
import type { BotSidebarLineNote } from '#shared/bots/sidebar/bot-sidebar-chat-groups'
import type {
  BotSidebarChatTrailing,
  BotSidebarWorkerPaging
} from '#shared/bots/sidebar/bot-sidebar-tree'
import type { botGroupStatusOf } from '#shared/bots/groups/bot-group-status'
import type { botFoldLiveStatus } from '#shared/bots/sidebar/bot-sidebar-workspaces'
import { hostKeyOfBot } from './core/host-bot-store'

export type MobileBotAvatarSource =
  /** `color` is its tile's, drawn behind the transparent picture; absent, the mascots' own sky blue. */
  | { kind: 'mascot'; id: BotMascotId; color?: string; outfit?: BotAvatarOutfit }
  /** A picture in hand, such as one just picked. */
  | { kind: 'image'; uri: string }
  /** A bot's uploaded picture, drawn once read; until then, `text`. */
  | { kind: 'upload'; hostKey: string; botId: string; avatar: string; text: string }
  | { kind: 'text'; text: string }

/** What a bot's row draws over its home folder's row. */
export type MobileBotRowFacts = {
  botId: string
  avatar: MobileBotAvatarSource
  /** Rolled up with its workspaces, for the bot's own screen. */
  status: BotRowStatus
  /** The row's dot: the bot's own turn only. */
  dot: BotRowStatus
  /** A folded row's glyph: its most urgent live workspace. */
  foldLive: ReturnType<typeof botFoldLiveStatus>
  /** Its home's and workers' workspace ids, whose sessions' usage-limit stops its line says. */
  workspaceIds: readonly string[]
  /** New Up next suggestions, counted apart from unread. */
  upNext?: number
  /** Its work that is someone else's: its line and Needs you count leave those agent rows out. */
  othersWork?: BotOthersWork
  /** What its line reads beside the home's agent rows: its Chat, its threads' links, its waits. */
  line: Omit<BotRowLineInput<never>, 'paused' | 'rows' | 'now' | 'startingSessionIds'>
  /** The first person asking for access, whom the Needs you line names. */
  askedForAccess?: string
  statusLine: string
  /** What it's for, cut to show the match and its matched words, when a search found it by that
   *  and not its name. */
  searchPurpose?: { text: string; ranges: readonly BotSearchRange[] }
  paused: boolean
  /** A server's bot: its computer, and that computer's word while it is down. */
  host?: { id: ExecutionHostId; label: string; word?: string }
}

/** What a group's row draws over its hidden home's row. */
export type MobileBotGroupRowFacts = {
  group: BotGroup
  members: readonly { id: string; name: string; avatar: MobileBotAvatarSource }[]
  dot: ReturnType<typeof botGroupStatusOf>
  /** A server's room: the computer it runs on, and that computer's word while it is down. */
  host?: { id: ExecutionHostId; label: string; word?: string }
}

/** What a bot's chat row draws: the shared tree's chat, and where its fold is kept. */
export type MobileBotChatRowFacts = {
  /** `hostBotsKey` of the bot's host, which the phone's chat folds are kept under. */
  hostKey: string
  botId: string
  chat: BotChatTreeChat
  foldable: boolean
  open: boolean
  trailing: BotSidebarChatTrailing | null
}

/** A chat's worker paging: "Show N more workers" for its next step, and "Show fewer" after a step. */
export type MobileBotChatPagingFacts = {
  /** `botChatFoldKey` of the chat, which its steps are kept under. */
  stepsKey: string
  steps: number
  paging: BotSidebarWorkerPaging | null
}

/** A worker's workspace under its chat: how deep it sits, and its note. */
export type MobileBotChatLineFacts = {
  /** 1 under its chat; each child workspace one more. */
  depth: number
  note?: BotSidebarLineNote
}

/** The bot's mascot, its upload, or its emoji or initial, as the desktop draws it. */
export function mobileBotAvatarSource(
  /** No id: a draft, whose upload no host can answer yet. */
  bot: Pick<Bot, 'name' | 'avatar' | 'avatarColor' | 'avatarOutfit'> & { id?: string },
  hostKey?: string
): MobileBotAvatarSource {
  const parsed = parseBotAvatar(bot.avatar)
  const outfit = wornBotOutfit(bot.avatarOutfit)
  if (parsed?.kind === 'mascot') {
    return {
      kind: 'mascot',
      id: parsed.id,
      ...(bot.avatarColor ? { color: bot.avatarColor } : {}),
      ...(outfit ? { outfit } : {})
    }
  }
  if (parsed?.kind === 'upload' && bot.avatar && bot.id) {
    const resolvedHostKey = hostKey ?? hostKeyOfBot(bot)
    if (resolvedHostKey) {
      return {
        kind: 'upload',
        hostKey: resolvedHostKey,
        botId: bot.id,
        avatar: bot.avatar,
        text: botFallback(bot)
      }
    }
  }
  return { kind: 'text', text: botFallback(bot) }
}

/** A bot a room's face is drawn from: one this host lists, or a paired computer's member as saved. */
type MobileBotFaceSource = Pick<Bot, 'id' | 'name' | 'avatar' | 'avatarColor' | 'avatarOutfit'> & {
  hostId?: string
}

/** A room's faces, every member in the room's order. A paired computer's member is on a computer this
 *  phone doesn't reach through `hostKey`, so its uploaded picture shows as letters. */
export function mobileBotGroupFaces(
  group: Pick<BotGroup, 'members' | 'remoteMembers'>,
  bots: readonly MobileBotFaceSource[],
  hostKey?: string
): { id: string; name: string; avatar: MobileBotAvatarSource }[] {
  return botGroupMemberBots(group, bots).map((bot) => {
    if ((bot.hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID) {
      return { id: bot.id, name: bot.name, avatar: mobileBotAvatarSource(bot, hostKey) }
    }
    const letters: MobileBotAvatarSource = { kind: 'text', text: botFallback(bot) }
    return {
      id: botHostKey(bot.hostId, bot.id),
      name: bot.name,
      avatar: parseBotAvatar(bot.avatar)?.kind === 'upload' ? letters : mobileBotAvatarSource(bot)
    }
  })
}

export const botMovingText = (computer: string, t: Translate) =>
  t('bots.move.row.moving', 'Moving to {{computer}}…', { computer })

// The desktop's words for a bot's state (its row's details card).
export function botStatusLine(
  status: BotRowStatus,
  { paused, movingTo }: { paused: boolean; movingTo?: string },
  t: Translate
): string {
  if (movingTo) {
    return botMovingText(movingTo, t)
  }
  if (paused) {
    return t('bots.row.paused', 'Paused')
  }
  switch (status) {
    case 'working':
      return t('sidebar.cardSlot.working', 'Working')
    case 'permission':
      return t('workspace.activity.permission', 'Needs permission')
    case 'active':
    case 'inactive':
      return t('bots.row.idle', 'Idle')
  }
}
