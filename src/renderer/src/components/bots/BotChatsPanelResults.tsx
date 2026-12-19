import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatSearchHit } from '../../../../shared/bots/bot-chat-tree-view'
import { BotChatTreeGroup } from './BotChatTreeGroup'
import { BotChatTreeWorkerRow } from './BotChatTreeWorkerRow'
import { canSelectClosedBotChat, useDeleteClosedBotChats } from './use-delete-closed-bot-chats'

export function useBotChatsPanelSelection(
  bot: Bot,
  offline: boolean,
  found: readonly BotChatSearchHit[],
  search: { pending: boolean; retry: () => void } | null | undefined,
  retryTree: () => void
) {
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null)
  const deletion = useDeleteClosedBotChats(bot)
  const allowed = deletion.available && !bot.shareViewer && !offline
  const chats = found.filter(({ matches }) => matches === null).map(({ chat }) => chat)
  const eligible = allowed ? chats.filter(canSelectClosedBotChat) : []
  const chosen = eligible.filter((chat) => selected?.has(chat.chatId))
  const toggle = (id: string, checked: boolean): void =>
    setSelected((current) => {
      if (!current) {
        return null
      }
      const next = new Set(current)
      if (checked) {
        next.add(id)
      } else {
        next.delete(id)
      }
      return next
    })
  const remove = async (): Promise<void> => {
    if (search?.pending) {
      return
    }
    const deleted = await deletion.remove(chosen)
    if (deleted === null) {
      return
    }
    if (deleted.length > 0) {
      setSelected((current) => {
        if (!current) {
          return null
        }
        const next = new Set(current)
        deleted.forEach((id) => next.delete(id))
        return next.size > 0 ? next : null
      })
    }
    retryTree()
    search?.retry()
  }
  return {
    chats,
    busy: deletion.busy,
    showToolbar: allowed && (selected !== null || eligible.length > 0),
    selected: allowed ? selected : null,
    count: chosen.length,
    canRemove: chosen.length > 0 && !search?.pending,
    start: () => setSelected(new Set()),
    clear: () => setSelected(null),
    toggle,
    remove
  }
}

type BulkSelection = ReturnType<typeof useBotChatsPanelSelection>

export function BotChatsBulkToolbar({ bulk }: { bulk: BulkSelection }): React.JSX.Element | null {
  const t = useTranslate()
  if (!bulk.showToolbar) {
    return null
  }
  return (
    <div className="flex flex-wrap items-center gap-1 px-0.5 pb-2">
      {bulk.selected ? (
        <>
          <Button size="sm" variant="ghost" onClick={bulk.clear}>
            {t('bots.chats.bulkCancel', 'Cancel selection')}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={!bulk.canRemove}
            onClick={() => void bulk.remove()}
          >
            {t('bots.chats.bulkDelete', 'Delete selected')}
          </Button>
          <span className="text-xs text-muted-foreground" role="status">
            {t('bots.chats.bulkCount', 'Selected: {{count}}', { count: bulk.count })}
          </span>
        </>
      ) : (
        <Button size="sm" variant="ghost" onClick={bulk.start}>
          {t('bots.chats.bulkSelect', 'Select closed chats')}
        </Button>
      )}
    </div>
  )
}

export function BotChatsPanelResults({
  bot,
  workspaceId,
  found,
  bulk,
  searching,
  hidePerson,
  workers,
  fold,
  loadMore
}: {
  bot: Bot
  workspaceId?: string
  found: readonly BotChatSearchHit[]
  bulk: BulkSelection
  searching: boolean
  hidePerson: boolean
  workers: ReadonlyMap<string, { open: boolean; limit: number }>
  fold: (id: string, open: boolean, limit: number) => void
  loadMore: (chatId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const workerHits = found.flatMap(({ chat, matches }) =>
    matches
      ? [...chat.running, ...chat.finished]
          .filter((worker) => matches.has(worker.key))
          .map((worker) => ({ chat, worker }))
      : []
  )
  return (
    <>
      {bulk.chats.map((chat) => (
        <div key={chat.chatId} className="flex min-w-0 items-start gap-1">
          {bulk.selected && canSelectClosedBotChat(chat) ? (
            <Checkbox
              className="mt-2.5 ml-2 shrink-0"
              checked={bulk.selected.has(chat.chatId)}
              onCheckedChange={(checked) => bulk.toggle(chat.chatId, checked === true)}
              aria-label={t('bots.chats.bulkSelectChat', 'Select {{title}}', {
                title: chat.title || t('bots.chats.untitled', 'New chat')
              })}
            />
          ) : null}
          <div className="min-w-0 flex-1">
            <BotChatTreeGroup
              bot={bot}
              workspaceId={workspaceId}
              chat={chat}
              hidePerson={hidePerson}
              unfolded={searching ? null : (workers.get(chat.chatId)?.open ?? false)}
              limit={workers.get(chat.chatId)?.limit}
              onFold={(open, limit) => fold(chat.chatId, open, limit)}
              loadMore={loadMore}
            />
          </div>
        </div>
      ))}
      {workerHits.length > 0 ? (
        <>
          <div className="px-2 pt-2.5 pb-1 text-xs font-medium text-muted-foreground">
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
    </>
  )
}
