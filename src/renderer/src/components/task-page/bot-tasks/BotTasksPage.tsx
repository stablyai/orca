import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ListChecks, MessageSquare, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { botRefKey } from '@/lib/bot-hosts'
import { openBotHome } from '@/lib/bot-catalog'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useAppStore } from '@/store'
import type { TaskProvider } from '../../../../../shared/work-items/task-providers'
import { BotAvatar } from '../../bots/BotAvatar'
import { BotItemView } from '../../bots/items/BotItemView'
import { BotItemSnoozeScope } from '../../bots/items/BotItemSnooze'
import { BotItemStatusNoteScope } from '../../bots/items/BotItemStatusNoteDialog'
import {
  BOT_TASK_SECTION_ORDER,
  countBotTasksByStatus,
  filterBotTasks,
  groupBotTasks,
  INITIAL_BOT_TASKS_FILTER,
  type BotTaskEntry,
  type BotTaskSectionId,
  type BotTasksFilterState
} from './bot-tasks-filtering'
import { BotTasksCreateDialog } from './BotTasksCreateDialog'
import { BotTasksFilterBar } from './BotTasksFilterBar'
import { BotTasksHeader } from './BotTasksHeader'
import { BotTasksListRow } from './BotTasksListRow'
import { useAllBotTasks } from './use-all-bot-tasks'

function sectionTitle(id: BotTaskSectionId, t: ReturnType<typeof useTranslate>): string {
  switch (id) {
    case 'needs_you':
      return t('bots.items.status.needsYou', 'Needs you')
    case 'working':
      return t('bots.items.status.working', 'In progress')
    case 'waiting':
      return t('bots.items.status.waiting', 'Waiting')
    case 'planned':
      return t('bots.items.status.planned', 'Planned')
    case 'snoozed':
      return t('bots.items.group.snoozed', 'Snoozed')
    case 'closed':
      return t('botTasks.tabs.closed', 'Closed')
  }
}

export function BotTasksPage({
  onOpenTracker
}: {
  onOpenTracker: (provider: TaskProvider) => void
}): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(60_000)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const {
    bots,
    hostLabels,
    machines,
    multiMachine,
    entries,
    loading,
    anyFailed,
    retryFailed,
    readers
  } = useAllBotTasks(now)

  const [filter, setFilter] = useState<BotTasksFilterState>(INITIAL_BOT_TASKS_FILTER)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)

  const counts = useMemo(() => countBotTasksByStatus(entries, filter, now), [entries, filter, now])
  const filtered = useMemo(() => filterBotTasks(entries, filter, now), [entries, filter, now])
  const grouped = useMemo(() => groupBotTasks(filtered, now), [filtered, now])

  const selectedEntry = useMemo<BotTaskEntry | null>(
    () => entries.find((entry) => entry.key === selectedKey) ?? filtered[0] ?? null,
    [entries, filtered, selectedKey]
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'n') {
        if (bots.length > 0) {
          event.preventDefault()
          setCreateOpen(true)
        }
        return
      }
      if (typing) {
        return
      }
      if (event.key.toLowerCase() === 'n' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (bots.length > 0) {
          event.preventDefault()
          setCreateOpen(true)
        }
      } else if (event.key === '/') {
        event.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [bots.length])

  const defaultCreateBotKey =
    filter.botKeys?.length === 1 ? filter.botKeys[0] : (selectedEntry?.botKey ?? null)

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" data-testid="bot-tasks-page">
      {readers}
      <BotTasksHeader
        counts={counts}
        hasBots={bots.length > 0}
        onNewTask={() => setCreateOpen(true)}
        onOpenTracker={onOpenTracker}
      />
      <BotTasksFilterBar
        filter={filter}
        onFilterChange={setFilter}
        counts={counts}
        machines={machines}
        bots={bots}
        hostLabels={hostLabels}
        searchRef={searchRef}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 w-full flex-col border-r border-border/60 md:w-[420px] md:shrink-0 lg:w-[460px]">
          {anyFailed ? (
            <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-destructive/10 px-4 py-1.5 text-xs text-destructive">
              <span>{t('botTasks.partialLoadFailed', 'Some machines could not be reached.')}</span>
              <Button variant="ghost" size="xs" className="h-6 gap-1" onClick={retryFailed}>
                <RefreshCw className="size-3" aria-hidden />
                {t('common.retry', 'Retry')}
              </Button>
            </div>
          ) : null}

          <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
            {loading ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-xs text-muted-foreground">
                {t('bots.items.loading', 'Loading items…')}
              </div>
            ) : bots.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
                <ListChecks className="size-6 text-muted-foreground" aria-hidden />
                <p className="text-sm font-medium text-foreground">
                  {t('botTasks.empty.noBotsTitle', 'No bots yet')}
                </p>
                <p className="max-w-[260px] text-xs text-muted-foreground">
                  {t(
                    'botTasks.empty.noBotsBody',
                    'Create a bot on this machine or pair a server to manage bot tasks here.'
                  )}
                </p>
              </div>
            ) : filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
                <ListChecks className="size-6 text-muted-foreground" aria-hidden />
                <p className="text-sm font-medium text-foreground">
                  {t('botTasks.empty.noMatchTitle', 'No matching tasks')}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5 text-xs"
                  onClick={() => setCreateOpen(true)}
                >
                  <Plus className="size-3.5" aria-hidden />
                  {t('botTasks.newTask', 'New task')}
                </Button>
              </div>
            ) : (
              BOT_TASK_SECTION_ORDER.map((sectionId) => {
                const sectionItems = grouped[sectionId]
                if (sectionItems.length === 0) {
                  return null
                }
                return (
                  <section key={sectionId} aria-label={sectionTitle(sectionId, t)}>
                    <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border/50 bg-muted/40 px-4 py-1.5 backdrop-blur-xs">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        {sectionTitle(sectionId, t)}
                      </span>
                      <span className="text-[11px] tabular-nums text-muted-foreground">
                        {sectionItems.length}
                      </span>
                    </div>
                    {sectionItems.map((entry) => (
                      <BotTasksListRow
                        key={entry.key}
                        entry={entry}
                        selected={selectedEntry?.key === entry.key}
                        showHostBadge={multiMachine || entry.hostLabel !== null}
                        now={now}
                        onSelect={(picked) => setSelectedKey(picked.key)}
                      />
                    ))}
                  </section>
                )
              })
            )}
          </div>
        </div>

        <div
          className={`min-h-0 flex-1 flex-col bg-background ${selectedKey ? 'flex' : 'hidden md:flex'}`}
        >
          {selectedEntry ? (
            <>
              <div className="flex items-center border-b border-border/60 px-3 py-1.5 md:hidden">
                <Button variant="ghost" size="xs" onClick={() => setSelectedKey(null)}>
                  {t('common.back', 'Back')}
                </Button>
              </div>
              <BotTaskDetailInspector entry={selectedEntry} />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-muted-foreground">
              <ListChecks className="size-6" aria-hidden />
              <span>
                {t(
                  'botTasks.detail.empty',
                  'Select a task to view details, comments, and actions.'
                )}
              </span>
            </div>
          )}
        </div>
      </div>

      <BotTasksCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        bots={bots}
        hostLabels={hostLabels}
        defaultBotKey={defaultCreateBotKey}
        onCreated={({ bot, item }) => {
          setSelectedKey(`${bot.hostId}\0${item.uid}`)
          if (filter.status === 'closed') {
            setFilter((prev) => ({ ...prev, status: 'open' }))
          }
        }}
      />
    </div>
  )
}

function BotTaskDetailInspector({ entry }: { entry: BotTaskEntry }): React.JSX.Element {
  const t = useTranslate()
  const { bot, item, hostLabel } = entry
  const offline = useBotHostOffline(bot.hostId)

  const handleOpenBotChat = (): void => {
    useAppStore.getState().closeTaskPage()
    openBotHome(bot)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col [--bot-item-surface:var(--background)]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <BotAvatar bot={bot} className="size-5 shrink-0 rounded text-2xs" />
          <span className="truncate text-xs font-medium text-foreground">{bot.name}</span>
          {hostLabel ? (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {hostLabel}
            </span>
          ) : null}
          {offline ? (
            <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] text-destructive">
              {t('common.offline', 'Offline')}
            </span>
          ) : null}
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="h-7 gap-1.5 text-xs"
          onClick={handleOpenBotChat}
          data-testid="bot-task-open-chat-button"
        >
          <MessageSquare className="size-3" aria-hidden />
          <span>{t('botTasks.detail.openBotChat', 'Open bot chat')}</span>
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <BotItemStatusNoteScope key={`${botRefKey(bot)}\0${item.uid}`}>
          <BotItemSnoozeScope>
            <BotItemView bot={bot} uid={item.uid} listed={item} />
          </BotItemSnoozeScope>
        </BotItemStatusNoteScope>
      </div>
    </div>
  )
}
