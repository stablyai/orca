import { useMemo } from 'react'
import { botTarget } from '@/lib/bot-hosts'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import {
  automationRunDot,
  type BotActivity,
  type BotSessionActivityRow
} from '#shared/bots/work/bot-activity-model'
import { openBotAutomation } from '../automations/bot-automation-open'
import { openBotSession } from '../chats/bot-session-open'
import { ActivitySection } from './ActivitySection'
import { WorkerActivityRow } from './WorkerActivityRow'
import { botActivityRowTitle } from './bot-activity-row-title'
import { botWorkerRowOpener } from './bot-worker-open'

const DAY_MS = 24 * 60 * 60 * 1000
const RECENT_ROWS = 3

function DailyActivityRow({
  bot,
  row,
  now
}: {
  bot: Bot
  row: BotSessionActivityRow
  now: number
}): React.JSX.Element {
  const target = botTarget(bot)
  const onOpen =
    row.kind === 'worker'
      ? botWorkerRowOpener(row, target)
      : row.kind === 'run'
        ? () => openBotAutomation(bot.hostId, row.automationId, row.runId)
        : () => openBotSession(bot, row.sessionId)
  const summary = row.kind === 'worker' ? (row.worker?.summary ?? undefined) : undefined
  return (
    <WorkerActivityRow
      dispatchId={
        row.kind === 'worker' ? row.dispatchId : row.kind === 'run' ? row.runId : row.sessionId
      }
      title={botActivityRowTitle(row)}
      dot={row.dot ?? (row.kind === 'run' ? automationRunDot(row.status) : 'done')}
      running={false}
      coordinator={bot.name}
      workspaceId={row.kind === 'worker' ? row.workspaceId : null}
      worker={row.kind === 'worker' ? row.worker : null}
      canStop={false}
      target={target}
      summary={summary}
      nested={{ settled: true }}
      meta={formatUiRelativeTime(row.at - now)}
      detail={
        summary ? (
          <span className="block truncate text-2xs text-muted-foreground">{summary}</span>
        ) : null
      }
      onOpen={onOpen ?? undefined}
    />
  )
}

export function BotDailyActivitySection({
  bot,
  activity,
  now
}: {
  bot: Bot
  activity: BotActivity
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const recent = useMemo(
    () => activity.completed.filter((row) => row.at > 0 && row.at >= now - DAY_MS),
    [activity.completed, now]
  )
  const running = activity.workers.length + activity.inProgress.length
  const failed = recent.filter(
    (row) => row.dot === 'failed' || (row.kind === 'run' && row.status === 'dispatch_failed')
  ).length
  const counts = [
    running > 0 ? t('bots.activity.dailyRunning', '{{value0}} running', { value0: running }) : null,
    recent.length > 0
      ? t('bots.activity.dailyFinished', '{{value0}} finished', { value0: recent.length })
      : null,
    failed > 0 ? t('bots.activity.dailyFailed', '{{value0}} failed', { value0: failed }) : null
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <ActivitySection title={t('bots.activity.last24Hours', 'Last 24 hours')}>
      {counts ? <p className="px-2 pb-1 text-2xs text-muted-foreground">{counts}</p> : null}
      {recent.length === 0 ? (
        <p className="px-2 pb-1 text-2xs text-muted-foreground">
          {t('bots.activity.dailyEmpty', 'Nothing finished in the last 24 hours.')}
        </p>
      ) : (
        recent
          .slice(0, RECENT_ROWS)
          .map((row) => <DailyActivityRow key={row.key} bot={bot} row={row} now={now} />)
      )}
    </ActivitySection>
  )
}
