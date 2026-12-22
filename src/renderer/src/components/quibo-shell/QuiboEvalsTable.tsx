import type React from 'react'
import { Fragment, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'
import { uiDateTimeFormat, uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboEngineTicket,
  QuiboTicketOutcome
} from '../../../../shared/quibo/control-room-types'
import {
  startToMergeMs,
  type QuiboEvalAverage,
  type QuiboEvalGroup,
  type QuiboEvalGrouping
} from './quibo-eval-totals'
import {
  QuiboEvaluationDetails,
  QuiboEvaluationToggle,
  type StartEvaluation
} from './QuiboTicketEvaluation'
import { NotKnown, UsageCost, UsageGroupName, usageGroupingLabel } from './QuiboUsageTable'

const PAGE_SIZE = 100
const DAY: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeZone: 'UTC' }
const PERCENT: Intl.NumberFormatOptions = { style: 'percent' }
const ONE_DECIMAL: Intl.NumberFormatOptions = { maximumFractionDigits: 1 }

function Duration({ ms }: { ms: number }): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const minutes = Math.round(ms / 60_000)
  const hours = Math.floor(minutes / 60)
  const parts =
    hours >= 24
      ? ([
          [Math.floor(hours / 24), 'day'],
          [hours % 24, 'hour']
        ] as const)
      : ([
          [hours, 'hour'],
          [minutes % 60, 'minute']
        ] as const)
  const shown = parts.filter(([value]) => value > 0)
  return (
    <>
      {(shown.length ? shown : [[0, 'minute'] as const])
        .map(([value, unit]) => formatUiNarrowDuration(value, unit, intlLocale))
        .join(' ')}
    </>
  )
}

function Average({
  value: { known, average },
  tickets,
  children
}: {
  value: QuiboEvalAverage
  tickets: number
  children: (average: number) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div>{average === null ? <NotKnown /> : children(average)}</div>
      <div className="text-2xs font-normal text-muted-foreground">
        {t('quibo.shell.evals.covers', 'covers {{known}} of {{total}}', { known, total: tickets })}
      </div>
    </>
  )
}

type Measure = { id: string; label: string; value: React.ReactNode }

/** Every measure of a group, each with the number of tickets behind it. */
export function useEvalMeasures(): (group: QuiboEvalGroup) => Measure[] {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const percent = (share: number): string => uiNumberFormat(PERCENT, intlLocale).format(share)
  return ({
    tickets,
    ciFirstPass,
    reviewRounds,
    merged,
    reverted,
    cost,
    startToMergeMs: time,
    followsTicket
  }) => [
    {
      id: 'ci',
      label: ciLabel(t),
      value: (
        <Average value={ciFirstPass} tickets={tickets}>
          {percent}
        </Average>
      )
    },
    {
      id: 'rounds',
      label: t('quibo.shell.evals.averageRounds', 'Avg. review rounds'),
      value: (
        <Average value={reviewRounds} tickets={tickets}>
          {(average) => uiNumberFormat(ONE_DECIMAL, intlLocale).format(average)}
        </Average>
      )
    },
    {
      id: 'reverted',
      label: revertedLabel(t),
      value: (
        <>
          <div>{merged ? percent(reverted / merged) : <NotKnown />}</div>
          <div className="text-2xs font-normal text-muted-foreground">
            {t('quibo.shell.evals.ofMerged', '{{reverted}} of {{merged}} merged', {
              reverted,
              merged
            })}
          </div>
        </>
      )
    },
    {
      id: 'cost',
      label: t('quibo.shell.evals.averageCost', 'Avg. cost (USD)'),
      value: (
        <Average value={cost} tickets={tickets}>
          {(average) => <UsageCost usage={{ cost: average, unknownSessions: 0 }} />}
        </Average>
      )
    },
    {
      id: 'time',
      label: t('quibo.shell.evals.averageTime', 'Avg. start to merge'),
      value: (
        <Average value={time} tickets={tickets}>
          {(average) => <Duration ms={average} />}
        </Average>
      )
    },
    {
      id: 'follows',
      label: followsLabel(t),
      value: (
        <Average value={followsTicket} tickets={tickets}>
          {percent}
        </Average>
      )
    }
  ]
}

const ciLabel = (t: Translate): string => t('quibo.shell.evals.ciFirstPass', 'CI first pass')
const revertedLabel = (t: Translate): string => t('quibo.shell.evals.reverted', 'Reverted')

const followsLabel = (t: Translate): string =>
  t('quibo.shell.evals.followsTicket', 'Follows the ticket')

const HEAD = 'px-2 py-2 text-right font-medium'
const CELL = 'px-2 py-2 text-right tabular-nums'

function Table({
  columns,
  children
}: {
  /** The first is the row's name and takes the space the others leave; the last may hold a button. */
  columns: readonly string[]
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="shrink-0 overflow-x-auto rounded-md border border-border bg-card scrollbar-sleek">
      <table className="w-full min-w-[1000px] table-fixed text-xs">
        <thead>
          <tr className="border-b border-border text-2xs text-muted-foreground">
            {columns.map((label, index) => (
              <th
                key={label}
                className={
                  index === 0
                    ? 'px-3 py-2 text-left font-medium'
                    : `${index === columns.length - 1 ? 'w-[124px]' : 'w-[96px]'} ${HEAD}`
                }
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

export function QuiboEvalGroupTable({
  groups,
  grouping
}: {
  /** Never empty. */
  groups: readonly QuiboEvalGroup[]
  grouping: QuiboEvalGrouping
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const measures = useEvalMeasures()
  return (
    <Table
      columns={[
        usageGroupingLabel(grouping, t),
        t('quibo.shell.evals.tickets', 'Tickets'),
        ...measures(groups[0]).map(({ label }) => label)
      ]}
    >
      {groups.map((group) => (
        <tr
          key={group.key ?? ''}
          data-testid="quibo-evals-row"
          className="border-b border-border last:border-0"
        >
          <td className="truncate px-3 py-2">
            <UsageGroupName groupKey={group.key} grouping={grouping} />
          </td>
          <td className={CELL}>{uiNumberFormat(ONE_DECIMAL, intlLocale).format(group.tickets)}</td>
          {measures(group).map(({ id, value }) => (
            <td key={id} className={CELL}>
              {value}
            </td>
          ))}
        </tr>
      ))}
    </Table>
  )
}

/** A dash is for what the ticket cannot have, such as CI with no pull request. */
function Fact({
  applies,
  children
}: {
  applies: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return applies ? (
    <>{children ?? <NotKnown />}</>
  ) : (
    <span className="text-muted-foreground">—</span>
  )
}

function TicketFactCells({ outcome }: { outcome: QuiboTicketOutcome }): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { facts } = outcome
  const noPullRequest = Boolean(facts?.checkedAt) && facts?.prNumber === null
  const notMerged = noPullRequest || (facts?.prState != null && facts.prState !== 'merged')
  const time = startToMergeMs(outcome)
  return (
    <>
      <td className={CELL}>
        {uiDateTimeFormat(DAY, intlLocale).format(new Date(outcome.closedAt))}
      </td>
      <td className={CELL}>
        {facts?.prNumber ? (
          `#${facts.prNumber}`
        ) : noPullRequest ? (
          t('quibo.shell.evals.noPullRequest', 'None')
        ) : (
          <NotKnown />
        )}
      </td>
      <td className={CELL}>
        <Fact applies={!noPullRequest}>
          {facts?.ciFirstPassed == null
            ? null
            : facts.ciFirstPassed
              ? t('quibo.shell.evals.passed', 'Passed')
              : t('quibo.shell.evals.failed', 'Failed')}
        </Fact>
      </td>
      <td className={CELL}>
        <Fact applies={!noPullRequest}>{facts?.reviewRounds}</Fact>
      </td>
      <td className={CELL}>
        <Fact applies={!notMerged}>
          {facts?.revertedBy
            ? t('quibo.shell.evals.revertedBy', 'By #{{number}}', { number: facts.revertedBy })
            : facts?.prState === 'merged'
              ? t('quibo.shell.evals.noRevert', 'None found')
              : null}
        </Fact>
      </td>
      <td className={CELL}>
        <UsageCost usage={{ cost: outcome.costUsd, unknownSessions: outcome.unknownSessions }} />
      </td>
      <td className={CELL}>
        <Fact applies={!notMerged}>{time === null ? null : <Duration ms={time} />}</Fact>
      </td>
    </>
  )
}

export function QuiboEvalTicketTable({
  outcomes,
  tickets,
  mayEvaluate,
  onEvaluate,
  onFindInPipeline
}: {
  outcomes: readonly QuiboTicketOutcome[]
  tickets: readonly QuiboEngineTicket[]
  mayEvaluate: boolean
  onEvaluate: StartEvaluation
  onFindInPipeline: (search: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [openId, setOpenId] = useState<string | null>(null)
  const detailsId = useId()
  const hiddenCount = Math.max(0, outcomes.length - limit)
  const ticketById = new Map(tickets.map((ticket) => [ticket.id, ticket]))
  return (
    <>
      <Table
        columns={[
          usageGroupingLabel('ticket', t),
          t('quibo.shell.evals.done', 'Done'),
          t('quibo.shell.evals.pullRequest', 'Pull request'),
          ciLabel(t),
          t('quibo.shell.evals.rounds', 'Review rounds'),
          revertedLabel(t),
          t('quibo.shell.costs.columnCost', 'Cost (USD)'),
          t('quibo.shell.evals.time', 'Start to merge'),
          followsLabel(t)
        ]}
      >
        {outcomes.slice(0, limit).map((outcome) => {
          const open = openId === outcome.ticketId
          return (
            <Fragment key={outcome.ticketId}>
              <tr
                data-testid="quibo-evals-row"
                className={open ? '' : 'border-b border-border last:border-0'}
              >
                <td className="max-w-0 px-3 py-2">
                  <div className="flex min-w-0">
                    <UsageGroupName
                      groupKey={outcome.ticketId}
                      grouping="ticket"
                      ticket={ticketById.get(outcome.ticketId)}
                      onFindInPipeline={onFindInPipeline}
                    />
                  </div>
                </td>
                <TicketFactCells outcome={outcome} />
                <td className={CELL}>
                  <QuiboEvaluationToggle
                    outcome={outcome}
                    open={open}
                    detailsId={detailsId}
                    onToggle={() => setOpenId(open ? null : outcome.ticketId)}
                  />
                </td>
              </tr>
              {open ? (
                <tr className="border-b border-border last:border-0">
                  <td id={detailsId} colSpan={9} className="px-3 pt-1 pb-3">
                    <QuiboEvaluationDetails
                      outcome={outcome}
                      mayStart={mayEvaluate}
                      onStart={onEvaluate}
                    />
                  </td>
                </tr>
              ) : null}
            </Fragment>
          )
        })}
      </Table>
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
