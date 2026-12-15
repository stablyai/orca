// The bots part of the `@` list: their rows above the files, a bot's chats in place of both, and
// what picking either writes, as the desktop's `@` list does.
import { useCallback, useMemo, useState } from 'react'
import type { ComposerAutocomplete } from '../../../../../../src/shared/native-chat/input/composer/native-chat-composer-autocomplete'
import {
  nativeChatRoomNameMatches,
  rankNativeChatRoomMembers
} from '../../../../../../src/shared/native-chat/input/native-chat-room-mentions'
import {
  botClientMentionToken,
  botMentionChatsMatching,
  botMentionToken
} from '../../../../../../src/shared/bots/bot-mention-context'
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

export function useMobileNativeChatMentionBotMenu(bots: MentionBots | undefined) {
  const t = useMobileTranslation()
  const recent = useMobileNativeChatRecentMentions()
  const [drill, setDrill] = useState<Drill | null>(null)
  const members = useMemo(
    () =>
      bots?.bots.map((bot) => ({
        name: bot.name,
        key: bot.key,
        recentKey: bot.key,
        ...(bot.purpose ? { detail: bot.purpose } : {}),
        ...(bot.paused ? { unavailable: 'paused' } : {})
      })) ?? [],
    [bots]
  )
  /** A spaced `@` query stays open while it names a bot, or filters the open bot's chats. */
  const nameMatches = useMemo(
    () =>
      bots
        ? (query: string) =>
            drill ? query.startsWith(drill.query) : nativeChatRoomNameMatches(members, query)
        : undefined,
    [bots, drill, members]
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
      const byKey = new Map(bots.bots.map((bot) => [bot.key, bot]))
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
    [bots, drill, members, recent, t]
  )

  const openChats = (row: BotRow, mention: Mention | null): void => {
    if (mention && !row.bot.paused && !row.bot.server && !row.bot.client) {
      setDrill({ botKey: row.bot.key, triggerKey: mention.triggerKey, query: mention.query })
      bots?.readChats(row.bot.key)
    }
  }

  /** What picking `row` writes in place of the `@` query; null when it writes nothing. */
  const pick = (row: MentionBotRow, mention: Mention | null): string | null => {
    switch (row.kind) {
      case 'bot': {
        const current = bots?.bots.find((candidate) => candidate.key === row.bot.key)
        if (!current || current.paused) {
          return null
        }
        // The chat's own bot alone is this chat: its row opens its other chats instead.
        if (current.own) {
          openChats(row, mention)
          return null
        }
        setDrill(null)
        recordMobileNativeChatRecentMention(current.key)
        if (current.client) {
          return botClientMentionToken(current, current.client)
        }
        return botMentionToken(current, undefined, current.server)
      }
      case 'bot-back':
        setDrill(null)
        return null
      case 'bot-chat': {
        setDrill(null)
        const current = bots?.bots.find((candidate) => candidate.key === row.bot.key)
        if (!current || current.paused || current.server || current.client) {
          return null
        }
        // Another bot's Home Chat is the bot alone; the chat's own bot's is picked by id.
        return row.chat.home && !current.own
          ? botMentionToken(current)
          : botMentionToken(current, row.chat.id)
      }
      case 'bot-chats-state':
        if (row.state === 'error') {
          bots?.readChats(row.bot.key)
        }
        return null
    }
  }

  /** Called while rendering: once its `@` is gone, the bot's chats close, so a later `@` starts at
   *  the bots. */
  const follow = (mention: Mention | null): void => {
    if (drill && (!mention || !bots || !openBot(bots, drill, mention))) {
      setDrill(null)
    }
  }

  return {
    nameMatches,
    listed,
    fileQuery: (mention: Mention) => searchedFiles(bots, drill, mention),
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
  return drill?.triggerKey === mention.triggerKey && mention.query.startsWith(drill.query)
    ? bots.bots.find((bot) => bot.key === drill.botKey)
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
