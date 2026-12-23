import type React from 'react'
import { useMemo, useState } from 'react'
import { CircleCheck, RefreshCw, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import {
  healthRows,
  isOlderComputer,
  mergeFailures,
  readHealth,
  waitingTickets
} from './quibo-factory-health'
import type { HealthProblem } from './quibo-health-computer-problems'
import { healthProblems } from './quibo-health-problems'
import { ComputersTable, FailuresTable, QueueTable, TimeAgo } from './QuiboHealthTables'
import type { QuiboPipelineTabProps } from './QuiboPipelineTab'
import { waitsForLaunch } from './quibo-held-ticket'
import { waitingTicketIds } from './quibo-waiting-agents'
import { useQuiboRepeatedFailures } from './use-quibo-repeated-failures'

function Problems({
  problems,
  checking
}: {
  problems: readonly HealthProblem[]
  checking: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (problems.length === 0) {
    return checking ? (
      <DelayedLoadingStatus label={t('quibo.shell.engine.checking', 'Checking…')} />
    ) : (
      <p
        role="status"
        className="flex items-center gap-2 rounded-md border border-status-success-border bg-status-success-background px-3 py-2 text-xs font-medium"
      >
        <CircleCheck className="size-4 text-status-success" />
        {t('quibo.shell.factoryHealth.noProblems', 'No problems found')}
      </p>
    )
  }
  return (
    <ul
      data-testid="quibo-health-problems"
      aria-label={t('quibo.shell.factoryHealth.problems', 'Problems')}
      className="shrink-0 divide-y divide-status-warning-border rounded-md border border-status-warning-border bg-status-warning-background text-xs"
    >
      {problems.map(({ key, title, advice }) => (
        <li key={key} className="flex gap-2 px-3 py-2">
          <TriangleAlert className="size-4 shrink-0 text-status-warning-text" />
          <div className="min-w-0">
            <div className="font-medium break-words">{title}</div>
            <div className="mt-0.5 break-words text-muted-foreground">{advice}</div>
          </div>
        </li>
      ))}
    </ul>
  )
}

function Section({
  title,
  detail,
  children
}: {
  title: string
  detail?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section aria-label={title} className="mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {detail ? <span className="text-xs text-muted-foreground">{detail}</span> : null}
      </div>
      {children}
    </section>
  )
}

function Note({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="text-xs text-muted-foreground">{children}</p>
}

export type QuiboHealthTabProps = {
  state: Pick<
    QuiboPipelineTabProps['state'],
    'activeComputer' | 'snapshot' | 'fleet' | 'workItems' | 'refreshAll'
  >
  activeOrg: QuiboOrgSummary
  onFindInPipeline: (search: string) => void
}

/** Whether the selected organisation's factory can work, and what to do when it cannot. */
export function QuiboHealthTab({
  state,
  activeOrg,
  onFindInPipeline
}: QuiboHealthTabProps): React.JSX.Element {
  const t = useTranslate()
  const [refreshCount, setRefreshCount] = useState(0)
  const { activeComputer, snapshot, fleet, workItems } = state
  const readings = useMemo(
    () => readHealth({ activeComputer, activeOrg, snapshot, fleet }),
    [activeComputer, activeOrg, snapshot, fleet]
  )
  const reports = useQuiboRepeatedFailures(readings, activeOrg.name, refreshCount)

  const rows = healthRows(readings)
  const ready = readings.filter((reading) => reading.state === 'ready')
  const machinesKnown =
    ready.length > 0 &&
    ready.every(
      (reading) => !isOlderComputer(reading) && !reading.snapshot?.unread?.includes('machines')
    )
  const tickets = workItems.tickets.filter(({ source }) => source?.orgName === activeOrg.name)
  const held = tickets.filter(waitsForLaunch).length
  const waiting = waitingTickets(tickets, rows, machinesKnown)
  const waitingIds = new Set(ready.flatMap(({ snapshot }) => [...waitingTicketIds(snapshot)]))
  const answers = ready.map(({ computer }) => reports[computer.id])
  const failures = mergeFailures(answers)
  const failuresRead = answers.some((report) => report?.status === 'ready')
  const failuresPending = answers.some((report) => report === undefined)
  const loading = readings.length === 0 || readings.some((reading) => reading.state === 'loading')
  const checking = loading || failuresPending || readings.some((reading) => reading.healthChecking)
  const problems = healthProblems({
    readings,
    rows,
    machinesKnown,
    waiting,
    failures,
    reports,
    tickets,
    orgName: activeOrg.name,
    t
  })
  const partly = ready.length < readings.length

  return (
    <div
      data-testid="quibo-health"
      aria-busy={checking || undefined}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pt-3 pb-5 scrollbar-sleek"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <Problems problems={problems} checking={checking} />
        </div>
        <Button
          variant="outline"
          size="toolbar"
          onClick={() => {
            setRefreshCount(refreshCount + 1)
            void state.refreshAll()
          }}
        >
          <RefreshCw />
          {t('quibo.shell.refresh', 'Refresh')}
        </Button>
      </div>

      <Section title={t('quibo.shell.factoryHealth.computers', 'Computers')}>
        <ComputersTable rows={rows} />
        {rows.some(({ reading }) => !reading) ? (
          <Note>
            {t(
              'quibo.shell.factoryHealth.engineOnlyNote',
              'Memory, disk and load are known only for the computers selected here. The engine reports the others.'
            )}
          </Note>
        ) : null}
      </Section>

      <Section
        title={t('quibo.shell.factoryHealth.queue', 'Queue')}
        detail={
          waiting.length > 0 ? (
            <>
              {t('quibo.shell.factoryHealth.queueLength', '{{count}} tickets waiting', {
                count: waiting.length,
                defaultValue_one: '{{count}} ticket waiting'
              })}
              {' · '}
              {t('quibo.shell.factoryHealth.oldest', 'oldest: {{ticket}}', {
                ticket: waiting[0].ticket.cardId
              })}
              {waiting[0].ticket.createdAt ? (
                <>
                  {', '}
                  <TimeAgo at={waiting[0].ticket.createdAt} />
                </>
              ) : null}
            </>
          ) : null
        }
      >
        {waiting.length > 0 ? (
          <QueueTable waiting={waiting} onFindInPipeline={onFindInPipeline} />
        ) : null}
        {ready.length === 0 ? (
          <Note>
            {loading
              ? t('quibo.shell.engine.checking', 'Checking…')
              : t(
                  'quibo.shell.factoryHealth.queueUnknown',
                  'Not known: no engine of this organisation answers.'
                )}
          </Note>
        ) : partly ? (
          <Note>
            {t(
              'quibo.shell.factoryHealth.queuePartly',
              'Tickets of computers that do not answer are missing here.'
            )}
          </Note>
        ) : waiting.length === 0 ? (
          <Note>{t('quibo.shell.factoryHealth.queueEmpty', 'No tickets are waiting.')}</Note>
        ) : null}
        {held > 0 ? (
          <Note>
            {t(
              'quibo.shell.factoryHealth.held',
              '{{count}} tickets wait for someone to press Launch. They are not in the queue.',
              {
                count: held,
                defaultValue_one:
                  '{{count}} ticket waits for someone to press Launch. It is not in the queue.'
              }
            )}
          </Note>
        ) : null}
      </Section>

      <Section
        title={t('quibo.shell.factoryHealth.failures', 'Repeated failures')}
        detail={t(
          'quibo.shell.factoryHealth.failuresPeriod',
          'Tickets that failed more than once in the last 7 days'
        )}
      >
        {failures.length > 0 ? (
          <FailuresTable
            failures={failures}
            tickets={tickets}
            waitingIds={waitingIds}
            onFindInPipeline={onFindInPipeline}
          />
        ) : (
          <Note>
            {failuresPending || (loading && !failuresRead)
              ? t('quibo.shell.engine.checking', 'Checking…')
              : failuresRead && answers.every((report) => report?.status === 'ready') && !partly
                ? t('quibo.shell.factoryHealth.noFailures', 'None.')
                : t(
                    'quibo.shell.factoryHealth.failuresUnknown',
                    'Not known. See the problems above.'
                  )}
          </Note>
        )}
      </Section>
    </div>
  )
}
