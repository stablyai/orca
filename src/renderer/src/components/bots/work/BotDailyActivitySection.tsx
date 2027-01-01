import { botTarget } from '@/lib/bot-hosts'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { selectOrchestrationWorkerWorkspaceLabel } from '@/components/bots/work/orchestration-worker-workspace-label'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import type { BotActivityRead } from '#shared/bots/work/bot-activity-schema'
import {
  automationRunDot,
  BOT_ACTIVITY_COMPLETED_LIMIT,
  type BotSessionActivityRow
} from '#shared/bots/work/bot-activity-model'
import {
  BOT_DAILY_WINDOW_MS,
  botActivityEndedAt,
  botDailyRows,
  botDailyTotals,
  type BotDailyTotals
} from '#shared/bots/work/bot-daily-activity'
import { sessionWorkerNeverStarted } from '#shared/orchestration-session-workers'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { openBotAutomation } from '../automations/bot-automation-open'
import { openBotSession } from '../chats/bot-session-open'
import { BotPanelSection } from '../panel/BotPanelSection'
import { ActivityRowButton } from './ActivityRowButton'
import { WorkerActivityRow } from './WorkerActivityRow'
import { botActivityRowTitle } from './bot-activity-row-title'
import { botWorkerRowOpener } from './bot-worker-open'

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
  const t = useTranslate()
  const locale = useIntlLocale()
  const dot = row.dot ?? (row.kind === 'run' ? automationRunDot(row.status) : 'done')
  const hasWorkspace = useAppStoreFields(
    [
      'folderWorkspaces',
      'repos',
      'worktreesByRepo',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId'
    ],
    (fields) =>
      row.kind === 'worker' && row.workspaceId
        ? selectOrchestrationWorkerWorkspaceLabel(fields, row.workspaceId) !== null
        : false
  )
  const meta = (
    <>
      {formatUiRelativeTime(Math.min(0, botActivityEndedAt(row) - now), locale)}
      <span className="sr-only">{`, ${agentStateLabel(dot, t)}`}</span>
    </>
  )
  // Only a worker with an agent, result or workspace has details to hover; else the card is empty.
  if (
    row.kind !== 'worker' ||
    !row.worker ||
    !(hasWorkspace || row.worker.summary || (row.worker.agent && isTuiAgent(row.worker.agent)))
  ) {
    const onOpen =
      row.kind === 'run'
        ? () => openBotAutomation(bot.hostId, row.automationId, row.runId)
        : row.kind === 'thread'
          ? () => openBotSession(bot, row.sessionId)
          : row.worker && sessionWorkerNeverStarted(row.worker)
            ? null
            : botWorkerRowOpener(row, bot)
    return (
      <div className="flex w-full min-w-0 rounded-sm hover:bg-accent">
        <ActivityRowButton
          icon={<AgentStateDot state={dot} />}
          title={botActivityRowTitle(row)}
          meta={meta}
          nested={{ settled: true }}
          disabled={!onOpen}
          onClick={onOpen ?? undefined}
        />
      </div>
    )
  }
  const target = botTarget(bot)
  const onOpen = sessionWorkerNeverStarted(row.worker) ? null : botWorkerRowOpener(row, bot)
  const summary = row.worker.summary ?? undefined
  return (
    <WorkerActivityRow
      dispatchId={row.dispatchId}
      title={botActivityRowTitle(row)}
      dot={dot}
      running={false}
      coordinator={bot.name}
      workspaceId={row.workspaceId}
      worker={row.worker}
      canStop={false}
      target={target}
      summary={summary}
      nested={{ settled: true }}
      meta={meta}
      detail={
        summary ? (
          <span className="block truncate text-2xs text-muted-foreground">{summary}</span>
        ) : null
      }
      onOpen={onOpen ?? undefined}
    />
  )
}

/** An older host sends no totals: a full list that fits the window can only give a floor. */
function listedTotals(
  completed: readonly BotSessionActivityRow[],
  now: number,
  completedWasCut: boolean
): BotDailyTotals {
  const cut =
    completedWasCut ||
    (completed.length >= BOT_ACTIVITY_COMPLETED_LIMIT &&
      completed.every((row) => botActivityEndedAt(row) >= now - BOT_DAILY_WINDOW_MS))
  return { ...botDailyTotals(botDailyRows(completed, now)), ...(cut ? { partial: true } : {}) }
}

function DailyCounts({
  running,
  totals
}: {
  running: number
  totals: BotDailyTotals
}): React.JSX.Element {
  const t = useTranslate()
  const plus = totals.partial ? '+' : ''
  // A cut count of zero is unknown, not zero.
  const known = (count: number) => !totals.partial || count > 0
  const counts = [
    t('bots.activity.dailyRunning', '{{count}} running', {
      count: running,
      defaultValue_one: '{{count}} running'
    }),
    known(totals.done)
      ? t('bots.activity.dailyDone', '{{count}}{{plus}} completed', {
          count: totals.done,
          plus,
          defaultValue_one: '{{count}}{{plus}} completed'
        })
      : null,
    known(totals.failed)
      ? t('bots.activity.dailyFailed', '{{count}}{{plus}} failed', {
          count: totals.failed,
          plus,
          defaultValue_one: '{{count}}{{plus}} failed'
        })
      : null
  ]
  return (
    <p className="px-2 pb-1 text-2xs text-muted-foreground">{counts.filter(Boolean).join(' · ')}</p>
  )
}

export function BotDailyActivitySection({
  bot,
  activity,
  now,
  completedWasCut
}: {
  bot: Bot
  activity: BotActivityRead
  now: number
  completedWasCut: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // The totals are as of the host's read, so the list's window ends there too.
  const readAt = activity.readAt ?? now
  const recent = botDailyRows(activity.completed, readAt).sort(
    (a, b) => botActivityEndedAt(b) - botActivityEndedAt(a)
  )
  const running = activity.workers.length + activity.inProgress.length
  const totals = activity.daily ?? listedTotals(activity.completed, readAt, completedWasCut)
  const anything = running + totals.done + totals.failed + recent.length > 0
  return (
    <BotPanelSection title={t('bots.activity.last24Hours', 'Last 24 hours')}>
      {anything ? <DailyCounts running={running} totals={totals} /> : null}
      {recent.length === 0 && !totals.partial && totals.done + totals.failed === 0 ? (
        <p className="px-2 pb-1 text-2xs text-muted-foreground">
          {t('bots.activity.dailyEmpty', 'Nothing finished in the last 24 hours.')}
        </p>
      ) : (
        recent
          .slice(0, RECENT_ROWS)
          .map((row) => <DailyActivityRow key={row.key} bot={bot} row={row} now={now} />)
      )}
    </BotPanelSection>
  )
}
