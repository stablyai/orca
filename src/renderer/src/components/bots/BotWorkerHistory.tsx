import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { useBotHostOffline } from '@/lib/bot-host-views'
import type { Bot } from '../../../../shared/bot-types'
import { botPersonPick, type BotChatPersonPick } from '../../../../shared/bots/chats/bot-chat-people'
import {
  BOT_WORKER_HISTORY_LIMIT,
  type BotChatTreeRead
} from '../../../../shared/bots/chat-tree/bot-chat-tree'
import { BotChatTreeReadSchema } from '../../../../shared/bots/chat-tree/bot-chat-tree-schema'
import { formatNativeChatDuration } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { botChatTreeWorkerOpen } from './chat-tree/BotChatTreeWorkerRow'
import { BotChatsPersonFilter } from './chats/BotChatsPersonFilter'
import { useBotPeoplePick } from './access/BotPersonPickItems'
import { workerHistory } from '../../../../shared/bots/bot-worker-history-view'

const HISTORY_DATE: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric'
}

export function BotChatHistoryTabs({
  bot,
  children
}: {
  bot: Bot
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tabs defaultValue="chats" className="min-h-0 flex-1">
      <TabsList size="segmented" className="mx-2 mt-2">
        <TabsTrigger value="chats">{t('bots.chats.title', 'Chats')}</TabsTrigger>
        <TabsTrigger value="history">{t('bots.history.title', 'Worker history')}</TabsTrigger>
      </TabsList>
      <TabsContent
        value="chats"
        forceMount
        className="flex min-h-0 flex-col data-[state=inactive]:hidden"
      >
        {children}
      </TabsContent>
      <TabsContent value="history" className="flex min-h-0 flex-col">
        <BotWorkerHistory key={`${bot.hostId}:${bot.id}`} bot={bot} />
      </TabsContent>
    </Tabs>
  )
}

function BotWorkerHistory({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const { id: botId, hostId } = bot
  const offline = useBotHostOffline(hostId)
  const entries = useBotPeoplePick(bot)
  const [picked, setPicked] = useState<BotChatPersonPick | null>(null)
  const pick = botPersonPick(entries, picked)
  const [days, setDays] = useState('7')
  const [read, setRead] = useState<{ tree: BotChatTreeRead; at: number } | 'error' | null>(null)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (offline) {
      return
    }
    let current = true
    void callBotRpc<unknown>({ hostId }, 'bots.chatTree', { botId, workerHistory: true })
      .then((value) => BotChatTreeReadSchema.parse(value))
      .then((result) => {
        if (current) {
          setRead({ tree: result, at: Date.now() })
        }
      })
      .catch(() => {
        if (current) {
          setRead('error')
        }
      })
    return () => {
      current = false
    }
  }, [botId, hostId, offline, revision])

  const unknown = t('bots.history.unknown', 'Unknown')
  const outcome = {
    completed: t('bots.history.completed', 'Completed'),
    failed: t('bots.history.failed', 'Failed'),
    stopped: t('bots.history.stopped', 'Stopped')
  }
  const snapshot = read && read !== 'error' ? read : null
  const tree = snapshot?.tree
  const { tasks, completed, split } = workerHistory(
    tree?.chats ?? [],
    pick,
    (snapshot?.at ?? 0) - Number(days) * 86_400_000
  )
  return (
    <div className="scrollbar-sleek min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pt-0.5 pb-2.5 text-xs wrap-anywhere">
      <div className="flex items-center gap-2">
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger size="xs" aria-label={t('bots.history.range', 'Date range')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="1">{t('bots.history.day', 'Last 24 hours')}</SelectItem>
            <SelectItem value="7">{t('bots.history.week', 'Last 7 days')}</SelectItem>
            <SelectItem value="30">{t('bots.history.month', 'Last 30 days')}</SelectItem>
          </SelectContent>
        </Select>
        <Button
          variant="link"
          size="inlineText"
          disabled={offline || !read}
          onClick={() => {
            setRead(null)
            refresh((n) => n + 1)
          }}
        >
          {t('bots.history.refresh', 'Refresh')}
        </Button>
        {entries ? (
          <div className="relative ml-auto size-6">
            <BotChatsPersonFilter entries={entries} pick={pick} onPick={setPicked} />
          </div>
        ) : null}
      </div>
      {offline || !tree?.workerHistory ? (
        <p role="status" className="text-muted-foreground">
          {offline
            ? t('bots.history.offline', 'Bot host offline')
            : read === 'error'
              ? t('bots.history.failedRead', 'Could not load worker history.')
              : tree
                ? t('bots.history.olderHost', 'Update the bot host to view worker history.')
                : t('bots.history.loading', 'Loading worker history…')}
        </p>
      ) : (
        <>
          <p className="text-2xs text-muted-foreground">
            {t(
              'bots.history.scope',
              '{{name}} · Up to {{count}} recent settled attempts on this host',
              { name: bot.name, count: BOT_WORKER_HISTORY_LIMIT }
            )}
          </p>
          {completed > 0 ? (
            <section className="space-y-1.5">
              <h3 className="font-medium">
                {t('bots.history.share', 'Task share by reported model · {{count}} completed', {
                  count: completed
                })}
              </h3>
              {split.map(([model, count]) => (
                <div key={model ? `model:${model}` : 'unknown'}>
                  <div className="flex justify-between gap-2">
                    <span className="truncate" title={model}>
                      {model || unknown}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {count} · {Math.round((count * 100) / completed)}%
                    </span>
                  </div>
                  <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                    <div
                      className="h-full bg-primary"
                      style={{ width: `${(count * 100) / completed}%` }}
                    />
                  </div>
                </div>
              ))}
            </section>
          ) : null}
          {!tasks.length ? (
            <p className="text-muted-foreground">
              {t('bots.history.empty', 'No settled tasks in this period.')}
            </p>
          ) : null}
          {tasks.map(({ last, attempts, at, retries, partial }) => {
            const date = uiDateTimeFormat(HISTORY_DATE).format(at)
            const elapsed =
              partial || last.settledUndated
                ? unknown
                : formatNativeChatDuration(Math.max(0, at - attempts[0]!.startedAt) / 1000, t)
            return (
              <details className="border-t pt-2" key={last.attempt.taskId}>
                <summary className="cursor-pointer rounded-sm wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="font-medium">{last.title}</span>
                  <span className="mt-1 block text-2xs text-muted-foreground">
                    {last.settledUndated
                      ? t('bots.history.started', 'Started {{date}}', { date })
                      : date}{' '}
                    · {outcome[last.attempt.outcome]} · {elapsed} ·{' '}
                    {t('bots.history.retries', 'Retries {{count}}', { count: retries })}
                  </span>
                  <span className="block text-2xs">
                    {last.attempt.providerReportedModel || unknown} ·{' '}
                    {t('bots.history.effort', 'Effort')}{' '}
                    {last.attempt.providerReportedEffort || unknown}
                  </span>
                </summary>
                {partial ? (
                  <p className="mt-1 text-2xs text-muted-foreground">
                    {t(
                      'bots.history.partial',
                      'Earlier attempts are missing. Counts cover the attempts shown.'
                    )}
                  </p>
                ) : null}
                {attempts.map((worker, i) => {
                  const a = worker.attempt
                  const open = botChatTreeWorkerOpen(bot, worker)
                  return (
                    <div
                      key={worker.key}
                      className="mt-2 space-y-1 rounded-md bg-muted/50 p-2 text-2xs wrap-anywhere"
                    >
                      <div className="flex items-center justify-between gap-2 font-medium">
                        <span>
                          {t('bots.history.attempt', 'Attempt {{count}}', { count: i + 1 })} ·{' '}
                          {outcome[a.outcome]}
                        </span>
                        {open ? (
                          <Button variant="link" size="inlineText" onClick={open}>
                            {t('bots.history.open', 'Open worker')}
                          </Button>
                        ) : null}
                      </div>
                      <div>
                        {t('bots.history.requested', 'Requested')} · {a.requestedAgent || unknown} ·{' '}
                        {a.requestedModel || unknown} · {a.requestedEffort || unknown}
                      </div>
                      <div>
                        {t('bots.history.launch', 'Launch')} · {a.launchModel || unknown} ·{' '}
                        {a.launchEffort || unknown}
                      </div>
                      {a.admittedModel || a.admittedEffort ? (
                        <div>
                          {t('bots.history.admitted', 'Admitted by host')} ·{' '}
                          {a.admittedModel || unknown} · {a.admittedEffort || unknown}
                        </div>
                      ) : null}
                      <div>
                        {t('bots.history.observed', 'Reported model / effort')} ·{' '}
                        {a.providerReportedModel || unknown} · {a.providerReportedEffort || unknown}
                      </div>
                      {worker.summary ? (
                        <p className="text-muted-foreground">{worker.summary}</p>
                      ) : null}
                    </div>
                  )
                })}
              </details>
            )
          })}
        </>
      )}
    </div>
  )
}
