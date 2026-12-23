// The bots part of the `@` list: their rows above the files, a bot's chats in place of both, and
// what picking either writes, as the desktop's `@` list does.
import { useCallback, useMemo, useState } from 'react'
import {
  isMentionTriggerAt,
  type ComposerAutocomplete
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-composer-autocomplete'
import {
  isExplicitMentionFilePathQuery,
  nativeChatRoomNameMatches,
  rankNativeChatRoomMembers,
  type RankableMember
} from '../../../../../../src/shared/native-chat/input/native-chat-room-mentions'
import { botDefaultChatRouting } from '../../../../../../src/shared/bot-types'
import {
  BOT_HOME_CHAT_TARGET,
  botMentionChatsMatching,
  botMentionToken
} from '../../../../../../src/shared/bots/bot-mention-context'
import { crossHostBotMentionToken } from '../../../../../../src/shared/bots/bot-mention-targets'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MENU_ROWS_PER_GROUP } from './mobile-native-chat-composer-menu'
import {
  recordMobileNativeChatRecentMention,
  useMobileNativeChatRecentMentions
} from './mobile-native-chat-recent-mentions'
import type { ComposerMenuRow, MentionBotRow } from './MobileNativeChatComposerMenu'
import type { MentionBot, MentionBots } from './use-mobile-native-chat-mention-bots'

/** A bot's chats open under the `@` typed at `triggerKey`, found by `query`. */
type Drill = { botKey: string; triggerKey: string; query: string }
type BotRow = Extract<ComposerMenuRow, { kind: 'bot' }>
type Mention = Extract<ComposerAutocomplete, { mode: 'mention' }>

type PreparedMentionBots = {
  members: readonly RankableMember[]
  byKey: ReadonlyMap<string, MentionBot>
}

const preparedBotsCache = new WeakMap<readonly MentionBot[], PreparedMentionBots>()

function preparedOf(bots: readonly MentionBot[]): PreparedMentionBots {
  const cached = preparedBotsCache.get(bots)
  if (cached) {
    return cached
  }
  const members: RankableMember[] = []
  const byKey = new Map<string, MentionBot>()
  for (const bot of bots) {
    byKey.set(bot.key, bot)
    members.push({
      name: bot.name,
      key: bot.key,
      recentKey: bot.key,
      ...(bot.purpose ? { detail: bot.purpose } : {}),
      ...(bot.paused ? { unavailable: 'paused' } : {})
    })
  }
  const prepared: PreparedMentionBots = { members, byKey }
  preparedBotsCache.set(bots, prepared)
  return prepared
}

function fileOnlyMatch(key: string, before: string, exited: boolean): boolean {
  const start = Number(key.slice(2))
  const ws = isMentionTriggerAt(before, start) ? before.slice(start + 1).search(/\s/) : null
  if (ws === null || ws < 0) {
    return ws === -1 && !exited
  }
  let i = before.indexOf('@', start + ws + 2)
  while (i !== -1 && !isMentionTriggerAt(before, i)) {
    i = before.indexOf('@', i + 1)
  }
  return i === -1
}

export function useMobileNativeChatMentionBotMenu(bots: MentionBots | undefined) {
  const t = useMobileTranslation()
  const recent = useMobileNativeChatRecentMentions()
  const [drill, setDrill] = useState<Drill | null>(null)
  const [fileOnly, setFileOnly] = useState<{ key: string; exited: boolean } | null>(null)
  /** A spaced `@` query stays open while it names a bot, or filters the open bot's chats. */
  const nameMatches = useMemo(
    () =>
      bots
        ? (query: string) =>
            !isExplicitMentionFilePathQuery(query) &&
            (drill
              ? query.startsWith(drill.query)
              : nativeChatRoomNameMatches(preparedOf(bots.bots).members, query))
        : undefined,
    [bots, drill]
  )

  /** The `@` list: a bot's chats alone while they show, else the bots above the files. */
  const listed = useCallback(
    (mention: Mention, filePaths: readonly string[]): ComposerMenuRow[] => {
      const files = (
        searchedFiles(bots, drill, mention) === null ? [] : filePaths.slice(0, MENU_ROWS_PER_GROUP)
      ).map((path) => ({ kind: 'file' as const, id: `file:${path}`, path }))
      if (!bots) {
        return files
      }
      const open = openBot(bots, drill, mention)
      if (open && drill) {
        // What was typed to find the bot stays; only what follows filters its chats.
        return [
          { kind: 'bot-back', id: 'bot-back', bot: open },
          ...chatRows(bots, open, mention.query.slice(drill.query.length), t)
        ]
      }
      const { members, byKey } = preparedOf(bots.bots)
      const ranked = rankNativeChatRoomMembers(members, mention.query, recent)
      const botRows = ranked.matches.flatMap((match, index): MentionBotRow[] => {
        const bot = byKey.get(match.value)
        return bot
          ? [
              {
                kind: 'bot',
                id: `bot:${bot.key}`,
                bot,
                chats: bots.chatPicks && !bot.paused && !bot.server && !bot.client,
                section: ranked.recentCount > 0 && index < ranked.recentCount ? 'recent' : 'bots'
              }
            ]
          : []
      })
      return [...botRows, ...files]
    },
    [bots, drill, recent, t]
  )

  const openChats = (row: BotRow, mention: Mention | null): void => {
    if (mention && !row.bot.server && !row.bot.client) {
      setDrill({ botKey: row.bot.key, triggerKey: mention.triggerKey, query: mention.query })
      bots?.readChats(row.bot.key)
    }
  }

  /** What picking `row` writes in place of the `@` query; null when it writes nothing. */
  const pick = (row: MentionBotRow, mention: Mention | null): string | null => {
    switch (row.kind) {
      case 'bot': {
        const current = bots ? preparedOf(bots.bots).byKey.get(row.bot.key) : undefined
        if (
          !current ||
          current.paused ||
          current.server !== row.bot.server ||
          current.client !== row.bot.client
        ) {
          return null
        }
        // The chat's own bot alone is this chat: its row opens its other chats instead.
        if (current.own) {
          openChats({ ...row, bot: current }, mention)
          return null
        }
        setDrill(null)
        recordMobileNativeChatRecentMention(current.key)
        return crossHostBotMentionToken(current, { server: current.server, client: current.client })
      }
      case 'bot-back':
        setDrill(null)
        return null
      case 'bot-chat':
        setDrill(null)
        if (row.bot.paused) {
          return null
        }
        // Another bot's Home Chat follows the bot alone when Home is default; under a non-Home
        // default it uses the explicit `home` sentinel so the owner's policy cannot override it.
        return row.chat.home && !row.bot.own
          ? botMentionToken(
              row.bot,
              botDefaultChatRouting(row.bot) === 'home' ? undefined : BOT_HOME_CHAT_TARGET
            )
          : botMentionToken(row.bot, row.chat.id)
      case 'bot-chats-state':
        if (row.state === 'error') {
          bots?.readChats(row.bot.key)
        }
        return null
    }
  }

  const follow = useCallback(
    (mention: Mention | null, beforeCaret?: string): void => {
      if (drill && (!mention || !bots || !openBot(bots, drill, mention))) {
        setDrill(null)
      }
      if (!fileOnly) {
        return
      }
      if (
        mention === null &&
        beforeCaret !== undefined &&
        fileOnlyMatch(fileOnly.key, beforeCaret, true)
      ) {
        if (!fileOnly.exited) {
          setFileOnly({ key: fileOnly.key, exited: true })
        }
      } else if (mention === null || fileOnly.exited || mention.triggerKey !== fileOnly.key) {
        setFileOnly(null)
      }
    },
    [bots, drill, fileOnly]
  )

  return {
    nameMatches,
    listed,
    isDrillOpen: (mention: Mention) => Boolean(bots && openBot(bots, drill, mention)),
    isFileOnlyActive: (beforeCaret: string) =>
      fileOnly !== null && fileOnlyMatch(fileOnly.key, beforeCaret, fileOnly.exited),
    isFileOnlyMention: (mention: Mention | null) =>
      mention !== null &&
      ((fileOnly !== null && !fileOnly.exited && fileOnly.key === mention.triggerKey) ||
        isExplicitMentionFilePathQuery(mention.query)),
    openFileOnly: (triggerKey: string) => {
      setDrill(null)
      setFileOnly({ key: triggerKey, exited: false })
    },
    clearFileOnly: () => setFileOnly(null),
    fileQuery: (mention: Mention, only = false) =>
      searchedFiles(only ? undefined : bots, drill, mention),
    openChats,
    pick,
    follow
  }
}

/** What files `@` searches for: none while a bot's chats show, or for a spaced query, which names
 *  a bot (file names never hold a space). */
function searchedFiles(
  bots: MentionBots | undefined,
  drill: Drill | null,
  mention: Mention
): string | null {
  return (bots && openBot(bots, drill, mention)) || /\s/.test(mention.query) ? null : mention.query
}

function openBot(bots: MentionBots, drill: Drill | null, mention: Mention): MentionBot | undefined {
  return drill?.triggerKey === mention.triggerKey &&
    !isExplicitMentionFilePathQuery(mention.query) &&
    mention.query.startsWith(drill.query)
    ? preparedOf(bots.bots).byKey.get(drill.botKey)
    : undefined
}

function chatRows(
  bots: MentionBots,
  bot: MentionBot,
  filter: string,
  t: Translate
): MentionBotRow[] {
  const read = bots.chats(bot.key)
  const state = (value: 'loading' | 'error' | 'none' | 'no-match'): MentionBotRow[] => [
    { kind: 'bot-chats-state', id: 'bot-chats-state', bot, state: value }
  ]
  if (!read || read.status === 'loading') {
    return state('loading')
  }
  if (read.status === 'error') {
    return state('error')
  }
  if (read.chats.length === 0) {
    return state('none')
  }
  // Searched by the title its row shows, as the desktop's list is.
  const searchable = read.chats.map((chat) => {
    const title = chat.home
      ? t('bots.chats.home', 'Home Chat')
      : chat.title || t('bots.chats.untitled', 'New chat')
    return { chat, search: `${title}\n${chat.lastSaid ?? chat.lastAsked ?? ''}` }
  })
  const shown = botMentionChatsMatching(searchable, filter).slice(0, MENU_ROWS_PER_GROUP)
  return shown.length === 0
    ? state('no-match')
    : shown.map(({ chat }) => ({ kind: 'bot-chat', id: `bot-chat:${chat.id}`, bot, chat }))
}
