import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { QuiboTicketOutcome } from '../../../../shared/quibo/control-room-types'
import {
  QuiboFactoryChoice,
  QuiboFactoryMessage,
  usagePeriodLabel,
  type QuiboCostsTabProps
} from './QuiboCostsTab'
import { QuiboEvalGroupTable, QuiboEvalTicketTable, useEvalMeasures } from './QuiboEvalsTable'
import { QuiboFactoryOfflineNotice } from './QuiboPipelineNotices'
import { formatComputerName } from './QuiboTopBar'
import { usageGroupingLabel } from './QuiboUsageTable'
import { groupEvals, summariseEvals, type QuiboEvalGrouping } from './quibo-eval-totals'
import { pipelineComputers, type QuiboPipelineComputer } from './quibo-pipeline-computers'
import { getQuiboEvalsRpc, startQuiboEvaluationRpc } from './quibo-runtime-client'
import type { QuiboUsagePeriod } from './quibo-usage-totals'
import { useQuiboPeriodReport } from './use-quibo-usage'

const PERIODS: readonly QuiboUsagePeriod[] = ['four-weeks', 'twelve-weeks', 'all']
const GROUPINGS: readonly (QuiboEvalGrouping | 'ticket')[] = ['week', 'agent', 'model', 'ticket']
/** Below this, one ticket moves a share by more than 10 points. */
const FEW_TICKETS = 10
const RUNNING_REFRESH_MS = 5_000

function Summary({ outcomes }: { outcomes: readonly QuiboTicketOutcome[] }): React.JSX.Element {
  const t = useTranslate()
  const measures = useEvalMeasures()
  return (
    <>
      <dl
        data-testid="quibo-evals-totals"
        className="flex shrink-0 flex-wrap gap-x-8 gap-y-3 rounded-md border border-border bg-card px-3 py-2.5"
      >
        {measures(summariseEvals(null, outcomes)).map(({ id, label, value }) => (
          <div key={id}>
            <dt className="text-2xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {outcomes.length < FEW_TICKETS ? (
        <p role="status" className="text-xs text-status-warning-text">
          {t(
            'quibo.shell.evals.fewTickets',
            'Only {{count}} done tickets in this period. One ticket can change these numbers a lot.',
            {
              count: outcomes.length,
              defaultValue_one:
                'Only {{count}} done ticket in this period, too few to say anything about the agents.'
            }
          )}
        </p>
      ) : null}
    </>
  )
}

function ComputerEvals({
  entry,
  orgName,
  period,
  grouping,
  refreshCount,
  onFindInPipeline
}: {
  entry: QuiboPipelineComputer
  orgName: string
  period: QuiboUsagePeriod
  grouping: QuiboEvalGrouping | 'ticket'
  refreshCount: number
  onFindInPipeline: (search: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const offline = entry.state === 'offline'
  const [rereads, setRereads] = useState(0)
  const report = useQuiboPeriodReport(getQuiboEvalsRpc, {
    target: entry.computer.target,
    reachable: entry.computer.connection === 'connected' && !offline,
    orgName,
    period,
    refreshCount: refreshCount + rereads
  })
  const evaluating =
    report?.status === 'ready' &&
    report.tickets.some(({ evaluationRun }) => evaluationRun?.status === 'running')
  // Polled only while an evaluation runs; the engine ends one that takes too long.
  useEffect(() => {
    if (!evaluating) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => setRereads((count) => count + 1),
      intervalMs: RUNNING_REFRESH_MS,
      slowWhileUnfocused: true
    })
  }, [evaluating])
  const computer = formatComputerName(entry.name)
  if (offline) {
    return (
      <QuiboFactoryOfflineNotice
        entry={entry}
        hint={t('quibo.shell.evals.offlineHint', 'Its results are not shown.')}
      />
    )
  }
  if (!report) {
    return <DelayedLoadingStatus label={t('quibo.shell.evals.loading', 'Loading results…')} />
  }
  if (report.status === 'needs-update') {
    return report.part === 'engine' ? (
      <QuiboFactoryMessage
        title={t('quibo.shell.costs.engineNeedsUpdate', 'The engine needs a newer version')}
        detail={t(
          'quibo.shell.evals.engineNeedsUpdateHint',
          'The {{organisation}} engine used by {{computer}} cannot report ticket results yet. Update it to see them.',
          { organisation: orgName, computer }
        )}
      />
    ) : (
      <QuiboFactoryMessage
        title={t('quibo.shell.costs.computerNeedsUpdate', '{{computer}} needs a newer version', {
          computer
        })}
        detail={t(
          'quibo.shell.evals.computerNeedsUpdateHint',
          'Quibo on that computer cannot report ticket results yet. Update it to see them.'
        )}
      />
    )
  }
  if (report.status === 'unavailable') {
    return (
      <QuiboFactoryMessage
        title={t('quibo.shell.evals.unavailable', 'Could not read results from {{computer}}', {
          computer
        })}
        detail={
          report.error || t('quibo.shell.costs.unavailableHint', 'Press Refresh to try again.')
        }
      />
    )
  }
  if (report.tickets.length === 0) {
    return (
      <QuiboFactoryMessage
        title={
          period === 'all'
            ? t('quibo.shell.evals.empty', 'No done tickets yet')
            : t('quibo.shell.evals.emptyPeriod', 'No tickets done in this period')
        }
        detail={t('quibo.shell.evals.emptyHint', 'A ticket appears here once it is done.')}
      />
    )
  }
  return (
    <>
      <Summary outcomes={report.tickets} />
      {grouping === 'ticket' ? (
        <QuiboEvalTicketTable
          key={period}
          outcomes={report.tickets}
          tickets={entry.snapshot?.tickets ?? []}
          mayEvaluate={
            !entry.snapshot ||
            (entry.snapshot.actorKind === 'person' && entry.snapshot.actorRole !== 'viewer')
          }
          onEvaluate={async (ticketId) => {
            const result = await startQuiboEvaluationRpc(entry.computer.target, {
              orgName,
              ticketId
            })
            setRereads((count) => count + 1)
            return result
          }}
          onFindInPipeline={onFindInPipeline}
        />
      ) : (
        <QuiboEvalGroupTable groups={groupEvals(report.tickets, grouping)} grouping={grouping} />
      )}
      {grouping === 'agent' || grouping === 'model' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.evals.sharedHint',
            'A ticket that several worked on counts in full under each of them, with its whole cost.'
          )}
        </p>
      ) : null}
    </>
  )
}

/** How the selected organisation's done tickets turned out, for each selected computer. */
export function QuiboEvalsTab({
  state,
  activeOrg,
  onFindInPipeline
}: QuiboCostsTabProps): React.JSX.Element {
  const t = useTranslate()
  const [period, setPeriod] = useState<QuiboUsagePeriod>('twelve-weeks')
  const [grouping, setGrouping] = useState<QuiboEvalGrouping | 'ticket'>('week')
  const [refreshCount, setRefreshCount] = useState(0)
  const { activeComputer, snapshot, fleet } = state
  const computers = useMemo(
    () => pipelineComputers({ activeComputer, activeOrg, snapshot, fleet }),
    [activeComputer, activeOrg, snapshot, fleet]
  )
  const several = computers.length > 1
  const notes = [
    t(
      'quibo.shell.evals.scopeNote',
      'Done tickets only, in the week they were done (from Monday, UTC). What is not known is left out of each average, and “covers” says how many tickets are in it.'
    ),
    t(
      'quibo.shell.evals.ciNote',
      'CI first pass skips a first run that a newer push cancelled, even if a job had already failed, so the real share may be lower.'
    ),
    t(
      'quibo.shell.evals.revertNote',
      'Reverted counts only reverts made with GitHub’s Revert button.'
    ),
    t(
      'quibo.shell.evals.startNote',
      'Start is when an agent first took the ticket. Costs are US dollars at API list prices, for recorded sessions only.'
    ),
    t(
      'quibo.shell.evals.followsNote',
      'Follows the ticket is an agent’s check of the merged pull request against the ticket. It costs money, so it runs only when you start one (group by Ticket and open a ticket), unless the engine is set to do it. It can be wrong.'
    ),
    ...(several
      ? [
          t(
            'quibo.shell.evals.perComputer',
            'Each computer is shown on its own. Computers that share a database list the same tickets, so do not add them up.'
          )
        ]
      : [])
  ]

  return (
    <div
      data-testid="quibo-evals"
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
      <ul className="space-y-0.5 text-xs text-muted-foreground">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
      {computers.map((entry) => (
        <section
          key={entry.computer.id}
          aria-label={formatComputerName(entry.name)}
          className="flex flex-col gap-3"
        >
          {several ? (
            <h2 className="mt-2 text-sm font-semibold">{formatComputerName(entry.name)}</h2>
          ) : null}
          <ComputerEvals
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
