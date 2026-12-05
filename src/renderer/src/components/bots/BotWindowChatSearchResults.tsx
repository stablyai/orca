import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatSearchResult } from '../../../../shared/bots/bot-chat-search'
import {
  botChatListView,
  botChatMoreMatchesNote,
  orderChatsTab
} from '../../../../shared/bots/bot-chat-tree-view'
import {
  createBotChatSearchHook,
  type BotChatSearchAsk
} from '../../../../shared/bots/use-bot-chat-search'
import { BotChatTreeGroup } from './BotChatTreeGroup'
import { BotChatTreeWorkerRow } from './BotChatTreeWorkerRow'
import { useBotOwnChatTree } from './use-bot-chat-tree'

const useBotChatSearch = createBotChatSearchHook({ useCallback, useEffect, useMemo, useState })

/** Inline search results for one bot's chats and workers inside the bot window sidebar. */
export function BotWindowChatSearchResults({
  bot,
  query,
  workspaceId
}: {
  bot: Bot
  query: string
  workspaceId: string
}): React.JSX.Element {
  const t = useTranslate()
  const tree = useBotOwnChatTree(bot)
  const chats = useMemo(() => orderChatsTab(tree.chats), [tree.chats])
  const { hostId, id: botId } = bot
  const ask = useCallback<BotChatSearchAsk>(
    (text) =>
      callBotRpc<BotChatSearchResult>({ hostId }, 'bots.chats.search', {
        botId,
        query: text
      }),
    [hostId, botId]
  )
  const search = useBotChatSearch(ask, chats, query)
  const { found, noMatch, searchFailed, moreMatches } = botChatListView(chats, {
    steps: 0,
    query,
    search
  })
  const chatHits = found.filter((hit) => hit.matches === null)
  const workerHits = found.flatMap(({ chat, matches }) =>
    matches
      ? [...chat.running, ...chat.finished]
          .filter((worker) => matches.has(worker.key))
          .map((worker) => ({ chat, worker }))
      : []
  )

  return (
    <div
      data-bot-window-search-results=""
      className="bot-sidebar-scrollbar flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-y-contain px-1.5 pb-2"
    >
      {chatHits.map(({ chat }) => (
        <BotChatTreeGroup
          key={chat.chatId}
          bot={bot}
          workspaceId={workspaceId}
          chat={chat}
          hidePerson
          unfolded={null}
          onFold={() => {}}
          loadMore={tree.loadMore}
        />
      ))}
      {workerHits.length > 0 ? (
        <>
          <div className="px-2 pt-2 pb-0.5 text-2xs font-medium text-muted-foreground">
            {t('bots.chats.workers', 'Workers')}
          </div>
          {workerHits.map(({ chat, worker }) => (
            <BotChatTreeWorkerRow
              key={`${chat.chatId}:${worker.key}`}
              bot={bot}
              worker={worker}
              chat={chat.title || t('bots.chats.untitled', 'New chat')}
              showChat
            />
          ))}
        </>
      ) : null}
      {noMatch ? (
        <p className="px-2 pt-2 text-2xs text-muted-foreground">
          {t('bots.chats.noMatch', 'No chats or workers match.')}
        </p>
      ) : null}
      {searchFailed ? (
        <p className="px-2 pt-2 text-2xs text-muted-foreground">
          {t('bots.chats.searchFailed', "Couldn't search this bot's chats.")}{' '}
          <Button variant="link" size="inlineText" onClick={search?.retry}>
            {t('bots.chats.searchRetry', 'Try again')}
          </Button>
        </p>
      ) : null}
      {moreMatches > 0 ? (
        <p className="px-2 pt-1 text-2xs text-muted-foreground">
          {botChatMoreMatchesNote(t, moreMatches)}
        </p>
      ) : null}
    </div>
  )
}
