import type React from 'react'
import { useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboOrgSummary,
  QuiboUsageGrouping,
  QuiboUsageReady
} from '../../../../shared/quibo/control-room-types'
import { pipelineComputers, type QuiboPipelineComputer } from './quibo-pipeline-computers'
import type { QuiboClaudeLimits } from './quibo-shell-types'
import { sortUsage, totalUsage, type QuiboUsagePeriod } from './quibo-usage-totals'
import { QuiboFactoryOfflineNotice } from './QuiboPipelineNotices'
import type { QuiboPipelineTabProps } from './QuiboPipelineTab'
import { formatComputerName } from './QuiboTopBar'
import { QuiboUsageTable, UsageCost, UsageCount, usageGroupingLabel } from './QuiboUsageTable'
import { useQuiboUsage } from './use-quibo-usage'

const PERIODS: readonly QuiboUsagePeriod[] = ['this-week', 'four-weeks', 'all']
const GROUPINGS: readonly QuiboUsageGrouping[] = ['ticket', 'agent', 'model', 'week']

export function usagePeriodLabel(period: QuiboUsagePeriod, t: Translate): string {
  switch (period) {
    case 'this-week':
      return t('quibo.shell.costs.thisWeek', 'This week')
    case 'four-weeks':
      return t('quibo.shell.costs.fourWeeks', 'Last 4 weeks')
    case 'twelve-weeks':
      return t('quibo.shell.costs.twelveWeeks', 'Last 12 weeks')
    case 'all':
      return t('quibo.shell.costs.allTime', 'All')
  }
}

export function QuiboFactoryChoice<T extends string>({
  label,
  options,
  value,
  optionLabel,
  onChange
}: {
  label: string
  options: readonly T[]
  value: T
  optionLabel: (option: T, t: Translate) => string
  onChange: (option: T) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="group" aria-label={label} className="flex items-center gap-1">
      <span aria-hidden className="mr-1 text-xs text-muted-foreground">
        {label}
      </span>
      {options.map((option) => (
        <Button
          key={option}
          size="toolbar"
          variant={option === value ? 'secondary' : 'ghost'}
          aria-pressed={option === value}
          onClick={() => onChange(option)}
        >
          {optionLabel(option, t)}
        </Button>
      ))}
    </div>
  )
}

function ClaudeQuota({
  name,
  limits
}: {
  name: string
  limits: QuiboClaudeLimits
}): React.JSX.Element {
  const t = useTranslate()
  const windows = [
    {
      label: t('quibo.shell.health.claudeFiveHour', 'Claude 5h limit'),
      percent: limits.fiveHourPercent,
      reset: limits.fiveHourReset
    },
    {
      label: t('quibo.shell.health.claudeWeekly', 'Claude weekly limit'),
      percent: limits.weeklyPercent,
      reset: limits.weeklyReset
    }
  ]
  return (
    <li className="flex flex-wrap gap-x-4 gap-y-1">
      <span>
        {t('quibo.shell.costs.quotaAccount', 'Claude account in use on {{computer}}', {
          computer: name
        })}
      </span>
      {windows.map(({ label, percent, reset }) =>
        percent === null ? null : (
          <span key={label} className="text-muted-foreground">
            {label}: <span className="text-foreground tabular-nums">{percent}%</span>
            {reset ? ` · ${reset}` : null}
          </span>
        )
      )}
    </li>
  )
}

export function QuiboUsageTotals({ report }: { report: QuiboUsageReady }): React.JSX.Element {
  const t = useTranslate()
  const total = totalUsage(report)
  const figures: [string, React.ReactNode][] = [
    [t('quibo.shell.costs.columnCost', 'Cost (USD)'), <UsageCost key="cost" usage={total} />],
    [
      t('quibo.shell.costs.columnSessions', 'Sessions'),
      <UsageCount key="sessions" value={total.sessions} />
    ],
    [
      t('quibo.shell.costs.input', 'Input tokens'),
      <UsageCount key="input" value={total.tokens?.input} />
    ],
    [
      t('quibo.shell.costs.output', 'Output tokens'),
      <UsageCount key="output" value={total.tokens?.output} />
    ],
    [
      t('quibo.shell.costs.cacheRead', 'Cache read'),
      <UsageCount key="cacheRead" value={total.tokens?.cacheRead} />
    ],
    [
      t('quibo.shell.costs.cacheWrite', 'Cache write'),
      <UsageCount key="cacheWrite" value={total.tokens?.cacheWrite} />
    ]
  ]
  return (
    <>
      <dl
        data-testid="quibo-costs-totals"
        className="flex shrink-0 flex-wrap gap-x-8 gap-y-3 rounded-md border border-border bg-card px-3 py-2.5"
      >
        {figures.map(([label, value]) => (
          <div key={label}>
            <dt className="text-2xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {total.unknownSessions > 0 ? (
        <p role="status" className="text-xs text-status-warning-text">
          {t(
            'quibo.shell.costs.unknownSessions',
            '{{count}} of {{total}} sessions have unknown usage or price. The numbers leave out what is not known, so the real totals may be higher.',
            {
              count: total.unknownSessions,
              total: total.sessions,
              defaultValue_one:
                '{{count}} of {{total}} sessions has unknown usage or price. The numbers leave out what is not known, so the real totals may be higher.'
            }
          )}
        </p>
      ) : null}
    </>
  )
}

export function QuiboFactoryMessage({
  title,
  detail
}: {
  title: string
  detail: string
}): React.JSX.Element {
  return (
    <div role="status" className="rounded-md border border-border bg-card px-3 py-2 text-xs">
      <div className="font-medium">{title}</div>
      <div className="mt-0.5 text-muted-foreground">{detail}</div>
    </div>
  )
}

type ComputerCostsProps = {
  entry: QuiboPipelineComputer
  orgName: string
  period: QuiboUsagePeriod
  /** Absent shows the totals only. */
  grouping?: QuiboUsageGrouping
  refreshCount: number
  onFindInPipeline?: (search: string) => void
}

export function QuiboComputerCosts({
  entry,
  orgName,
  period,
  grouping,
  refreshCount,
  onFindInPipeline
}: ComputerCostsProps): React.JSX.Element {
  const t = useTranslate()
  const offline = entry.state === 'offline'
  const report = useQuiboUsage({
    target: entry.computer.target,
    reachable: entry.computer.connection === 'connected' && !offline,
    orgName,
    period,
    refreshCount
  })
  const computer = formatComputerName(entry.name)
  if (offline) {
    return (
      <QuiboFactoryOfflineNotice
        entry={entry}
        hint={t('quibo.shell.costs.offlineHint', 'Its costs are not shown.')}
      />
    )
  }
  if (!report) {
    return <DelayedLoadingStatus label={t('quibo.shell.costs.loading', 'Loading costs…')} />
  }
  if (report.status === 'needs-update') {
    return report.part === 'engine' ? (
      <QuiboFactoryMessage
        title={t('quibo.shell.costs.engineNeedsUpdate', 'The engine needs a newer version')}
        detail={t(
          'quibo.shell.costs.engineNeedsUpdateHint',
          'The {{organisation}} engine used by {{computer}} cannot report costs yet. Update it to see them.',
          { organisation: orgName, computer }
        )}
      />
    ) : (
      <QuiboFactoryMessage
        title={t('quibo.shell.costs.computerNeedsUpdate', '{{computer}} needs a newer version', {
          computer
        })}
        detail={t(
          'quibo.shell.costs.computerNeedsUpdateHint',
          'Quibo on that computer cannot report costs yet. Update it to see them.'
        )}
      />
    )
  }
  if (report.status === 'unavailable') {
    return (
      <QuiboFactoryMessage
        title={t('quibo.shell.costs.unavailable', 'Could not read costs from {{computer}}', {
          computer
        })}
        detail={
          report.error || t('quibo.shell.costs.unavailableHint', 'Press Refresh to try again.')
        }
      />
    )
  }
  if (report.week.length === 0) {
    return (
      <QuiboFactoryMessage
        title={
          period === 'all'
            ? t('quibo.shell.costs.empty', 'No agent sessions recorded yet')
            : t('quibo.shell.costs.emptyPeriod', 'No agent sessions recorded in this period')
        }
        detail={t(
          'quibo.shell.costs.emptyHint',
          'The engine records a session’s tokens and cost when its run ends.'
        )}
      />
    )
  }
  return (
    <>
      <QuiboUsageTotals report={report} />
      {grouping && onFindInPipeline ? (
        <QuiboUsageTable
          key={`${period} ${grouping}`}
          groups={sortUsage(report, grouping)}
          grouping={grouping}
          tickets={entry.snapshot?.tickets ?? []}
          onFindInPipeline={onFindInPipeline}
        />
      ) : null}
      {grouping === 'model' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.costs.modelHint',
            'A session that used several models is counted under each of them.'
          )}
        </p>
      ) : null}
    </>
  )
}

export type QuiboCostsTabProps = {
  state: Pick<QuiboPipelineTabProps['state'], 'activeComputer' | 'snapshot' | 'fleet'>
  activeOrg: QuiboOrgSummary
  onFindInPipeline: (search: string) => void
}

/** What the selected organisation's agent sessions used, for each selected computer. */
export function QuiboCostsTab({
  state,
  activeOrg,
  onFindInPipeline
}: QuiboCostsTabProps): React.JSX.Element {
  const t = useTranslate()
  const [period, setPeriod] = useState<QuiboUsagePeriod>('this-week')
  const [grouping, setGrouping] = useState<QuiboUsageGrouping>('ticket')
  const [refreshCount, setRefreshCount] = useState(0)
  const { activeComputer, snapshot, fleet } = state
  const computers = useMemo(
    () => pipelineComputers({ activeComputer, activeOrg, snapshot, fleet }),
    [activeComputer, activeOrg, snapshot, fleet]
  )
  const quotas = computers.flatMap(({ computer, name }) => {
    const limits = fleet.find((entry) => entry.computer.id === computer.id)?.claudeLimits
    const known = limits && (limits.fiveHourPercent !== null || limits.weeklyPercent !== null)
    return known && computer.connection === 'connected'
      ? [{ id: computer.id, name: formatComputerName(name), limits }]
      : []
  })
  const several = computers.length > 1

  return (
    <div
      data-testid="quibo-costs"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pt-3 pb-5 scrollbar-sleek"
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <QuiboFactoryChoice
          label={t('quibo.shell.costs.period', 'Period')}
          options={PERIODS}
          value={period}
          optionLabel={usagePeriodLabel}
          onChange={setPeriod}
        />
        <QuiboFactoryChoice
          label={t('quibo.shell.costs.breakdown', 'Group by')}
          options={GROUPINGS}
          value={grouping}
          optionLabel={usageGroupingLabel}
          onChange={setGrouping}
        />
        <Button
          variant="outline"
          size="toolbar"
          className="ml-auto"
          onClick={() => setRefreshCount(refreshCount + 1)}
        >
          <RefreshCw />
          {t('quibo.shell.refresh', 'Refresh')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'quibo.shell.costs.priceNote',
          'US dollars at API list prices, not what a subscription charges. Weeks start on Monday, UTC.'
        )}
      </p>
      {quotas.length > 0 ? (
        <ul aria-label={t('quibo.shell.costs.quota', 'Claude limits')} className="text-xs">
          {quotas.map(({ id, name, limits }) => (
            <ClaudeQuota key={id} name={name} limits={limits} />
          ))}
        </ul>
      ) : null}
      {several ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.costs.perComputer',
            'Each computer is shown on its own. Computers that share a database list the same sessions, so do not add them up.'
          )}
        </p>
      ) : null}
      {computers.map((entry) => (
        <section
          key={entry.computer.id}
          aria-label={formatComputerName(entry.name)}
          className="flex flex-col gap-3"
        >
          {several ? (
            <h2 className="mt-2 text-sm font-semibold">{formatComputerName(entry.name)}</h2>
          ) : null}
          <QuiboComputerCosts
            entry={entry}
            orgName={activeOrg.name}
            period={period}
            grouping={grouping}
            refreshCount={refreshCount}
            onFindInPipeline={onFindInPipeline}
          />
        </section>
      ))}
    </div>
  )
}
