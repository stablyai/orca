import { parseBotAvatar, type BotMascotId } from '../../../src/shared/bot-avatar'
import type { Bot } from '../../../src/shared/bot-types'
import { wornBotOutfit, type BotAvatarOutfit } from '../../../src/shared/bots/bot-avatar-outfit'
import { botFallback } from '../../../src/shared/bots/bot-avatar-fallback'
import type { BotRowStatus } from '../../../src/shared/bots/bot-row-status'
import type { BotSidebarBodyLocation } from '../../../src/shared/bots/bot-sidebar-body-location'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import type {
  BotChatTranslate as Translate,
  BotChatTreeChat
} from '../../../src/shared/bots/bot-chat-tree'
import type { BotRowLineInput } from '../../../src/shared/bots/bot-row-line'
import type { BotOthersWork } from '../../../src/shared/bots/bot-others-work'
import type { BotSearchRange } from '../../../src/shared/bots/bot-sidebar-search'
import type { BotSidebarLineNote } from '../../../src/shared/bots/bot-sidebar-chat-groups'
import type {
  BotSidebarChatTrailing,
  BotSidebarWorkerPaging
} from '../../../src/shared/bots/bot-sidebar-tree'
import type { botGroupStatusOf } from '../../../src/shared/bots/bot-group-status'
import type { botFoldLiveStatus } from '../../../src/shared/bots/bot-sidebar-workspaces'
import { hostKeyOfBot } from './host-bot-store'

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
  /** Its folder path in a flat search list, e.g. "Work / Mobile". */
  folderPath?: string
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
  /** The paired host whose device-local room fold this row toggles. */
  hostKey?: string
  /** The host-qualified room key, prefixed for its fold store. */
  foldKey?: string
  /** Present when the room has bots below it; undefined leaves no chevron. */
  expanded?: boolean
}

/** A named Bot folder's row, drawn over its first visible descendant's row. */
export type MobileBotFolderRowFacts = {
  folderId: string
  name: string
  /** The paired host whose device-local folder fold this row toggles. */
  hostKey: string
  /** The folder key, prefixed for its fold store. */
  foldKey: string
  expanded: boolean
  hasChildren: boolean
  /** Bots anywhere below this folder, counted once each. */
  memberCount: number
  /** What waits on the owner below this folder: items, asks and permission workers. */
  attentionCount: number
  /** Bots below this folder that are working or monitoring now. */
  workingCount: number
  /** Bots below this folder with unread messages. */
  unreadCount: number
}

/** A group chat's link to a bot, whether the link is its own row or the bot's body row. */
export type MobileBotGroupLinkFacts = {
  botId: string
  name: string
  /** The paired host whose device-local folds this list uses. */
  hostKey: string
  botHostId: ExecutionHostId
  /** The group chat this link belongs to, and whether its last bot may leave. */
  group: {
    id: string
    name: string
    hostId: ExecutionHostId
    canRemove: boolean
  }
  /** Where the bot's own row sits, for the link's label and showing that row. */
  body: {
    location: BotSidebarBodyLocation
    folderIds: readonly string[]
    groupFoldKey: string | null
  }
}

/** A second room membership for a bot whose full row lives elsewhere in the tree. */
export type MobileBotMemberRowFacts = MobileBotGroupLinkFacts & {
  avatar: MobileBotAvatarSource
  chatSessionId: string | null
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

export function hostBotActivityAt(rows: readonly { lastActivityAt?: number }[]): number {
  return Math.max(0, ...rows.map((row) => row.lastActivityAt ?? 0).filter(Number.isFinite))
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

// The desktop's words for a bot's state (its row's details card).
export function botStatusLine(status: BotRowStatus, paused: boolean, t: Translate): string {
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

/** The link label's bot location: the top level, a folder, or a group chat. */
export function mobileBotBodyLocationLabel(location: BotSidebarBodyLocation, t: Translate): string {
  if (location.kind === 'folder') {
    return t('bots.groups.bodyLocationFolder', 'bot in folder “{{name}}”', {
      name: location.name
    })
  }
  if (location.kind === 'group') {
    return t('bots.groups.bodyLocationGroup', 'bot in group chat “{{name}}”', {
      name: location.name
    })
  }
  return t('bots.groups.bodyLocationRoot', 'bot at the top level')
}
