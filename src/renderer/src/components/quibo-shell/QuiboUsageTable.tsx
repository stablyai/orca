import type React from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { uiDateTimeFormat, uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboEngineTicket,
  QuiboUsageGroup,
  QuiboUsageGrouping
} from '../../../../shared/quibo/control-room-types'

const PAGE_SIZE = 100
const COUNT: Intl.NumberFormatOptions = {}
const USD: Intl.NumberFormatOptions = { style: 'currency', currency: 'USD' }
const WEEK: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeZone: 'UTC' }

function formatUsd(amount: number, intlLocale: string): string {
  const { format } = uiNumberFormat(USD, intlLocale)
  // A small cost must not read as nothing.
  return amount > 0 && amount < 0.01 ? `< ${format(0.01)}` : format(amount)
}

export function NotKnown(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="text-muted-foreground">{t('quibo.shell.factory.notKnown', 'Not known')}</span>
  )
}

export function UsageCount({ value }: { value: number | undefined }): React.JSX.Element {
  const intlLocale = useIntlLocale()
  return value === undefined ? <NotKnown /> : <>{uiNumberFormat(COUNT, intlLocale).format(value)}</>
}

/** Says "at least" when some of the sessions behind the sum have no known cost. */
export function UsageCost({
  usage
}: {
  usage: Pick<QuiboUsageGroup, 'cost' | 'unknownSessions'>
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (usage.cost === null) {
    return <NotKnown />
  }
  const cost = formatUsd(usage.cost, intlLocale)
  return (
    <>
      {usage.unknownSessions > 0
        ? t('quibo.shell.costs.atLeast', 'At least {{cost}}', { cost })
        : cost}
    </>
  )
}

export function usageGroupingLabel(grouping: QuiboUsageGrouping, t: Translate): string {
  switch (grouping) {
    case 'ticket':
      return t('quibo.shell.costs.byTicket', 'Ticket')
    case 'agent':
      return t('quibo.shell.costs.byAgent', 'Agent')
    case 'model':
      return t('quibo.shell.costs.byModel', 'Model')
    case 'week':
      return t('quibo.shell.costs.byWeek', 'Week')
  }
}

export function UsageGroupName({
  groupKey,
  grouping,
  ticket,
  onFindInPipeline
}: {
  groupKey: string | null
  grouping: QuiboUsageGrouping
  ticket?: QuiboEngineTicket
  onFindInPipeline?: (search: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (groupKey === null) {
    return (
      <span className="text-muted-foreground">
        {grouping === 'model' ? t('quibo.shell.costs.unknownModel', 'Unknown model') : <NotKnown />}
      </span>
    )
  }
  if (grouping === 'week') {
    return <>{uiDateTimeFormat(WEEK, intlLocale).format(new Date(`${groupKey}T00:00:00Z`))}</>
  }
  if (grouping !== 'ticket') {
    return <span className="font-mono">{groupKey}</span>
  }
  if (!ticket) {
    return (
      <span className="truncate font-mono text-muted-foreground" title={groupKey}>
        {groupKey}
      </span>
    )
  }
  return (
    <Button
      variant="link"
      size="inlineText"
      className="max-w-full min-w-0"
      onClick={() => onFindInPipeline?.(ticket.title)}
    >
      <span className="flex min-w-0 items-center gap-2 font-normal">
        <span className="shrink-0 font-mono text-muted-foreground">{ticket.cardId}</span>
        <span className="truncate text-[13px]" title={ticket.title}>
          {ticket.title}
        </span>
      </span>
    </Button>
  )
}

export function QuiboUsageTable({
  groups,
  grouping,
  tickets,
  onFindInPipeline
}: {
  groups: readonly QuiboUsageGroup[]
  grouping: QuiboUsageGrouping
  tickets: readonly QuiboEngineTicket[]
  onFindInPipeline: (search: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [limit, setLimit] = useState(PAGE_SIZE)
  const hiddenCount = Math.max(0, groups.length - limit)
  const ticketById = new Map(tickets.map((ticket) => [ticket.id, ticket]))
  const head = 'px-3 py-2 text-right font-medium'
  const cell = 'px-3 py-2 text-right tabular-nums'
  return (
    <>
      <div className="shrink-0 overflow-x-auto rounded-md border border-border bg-card scrollbar-sleek">
        <table className="w-full min-w-[880px] table-fixed text-xs">
          <thead>
            <tr className="border-b border-border text-2xs text-muted-foreground">
              <th className="px-3 py-2 text-left font-medium">{usageGroupingLabel(grouping, t)}</th>
              <th className={`w-[76px] ${head}`}>
                {t('quibo.shell.costs.columnSessions', 'Sessions')}
              </th>
              <th className={`w-[76px] ${head}`}>
                {t('quibo.shell.costs.columnUnknown', 'Unknown')}
              </th>
              <th className={`w-[108px] ${head}`}>
                {t('quibo.shell.costs.input', 'Input tokens')}
              </th>
              <th className={`w-[108px] ${head}`}>
                {t('quibo.shell.costs.output', 'Output tokens')}
              </th>
              <th className={`w-[112px] ${head}`}>
                {t('quibo.shell.costs.cacheRead', 'Cache read')}
              </th>
              <th className={`w-[104px] ${head}`}>
                {t('quibo.shell.costs.cacheWrite', 'Cache write')}
              </th>
              <th className={`w-[128px] ${head}`}>
                {t('quibo.shell.costs.columnCost', 'Cost (USD)')}
              </th>
            </tr>
          </thead>
          <tbody>
            {groups.slice(0, limit).map((group) => (
              <tr
                key={group.key ?? ''}
                data-testid="quibo-costs-row"
                className="border-b border-border last:border-0"
              >
                <td className="max-w-0 px-3 py-2">
                  <div className="flex min-w-0">
                    <UsageGroupName
                      groupKey={group.key}
                      grouping={grouping}
                      ticket={group.key === null ? undefined : ticketById.get(group.key)}
                      onFindInPipeline={onFindInPipeline}
                    />
                  </div>
                </td>
                <td className={cell}>
                  <UsageCount value={group.sessions} />
                </td>
                <td
                  className={`${cell} ${group.unknownSessions ? 'text-status-warning-text' : ''}`}
                >
                  <UsageCount value={group.unknownSessions} />
                </td>
                <td className={cell}>
                  <UsageCount value={group.tokens?.input} />
                </td>
                <td className={cell}>
                  <UsageCount value={group.tokens?.output} />
                </td>
                <td className={cell}>
                  <UsageCount value={group.tokens?.cacheRead} />
                </td>
                <td className={cell}>
                  <UsageCount value={group.tokens?.cacheWrite} />
                </td>
                <td className={cell}>
                  <UsageCost usage={group} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hiddenCount > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => setLimit(limit + PAGE_SIZE)}
        >
          {t('quibo.shell.cloud.showMore', 'Show {{count}} more', {
            count: Math.min(hiddenCount, PAGE_SIZE)
          })}
        </Button>
      ) : null}
    </>
  )
}
