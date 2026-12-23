import type React from 'react'
import { useEffect, useState } from 'react'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { QuiboEvaluationDetails } from './QuiboTicketEvaluation'
import { QuiboTicketNote, QuiboTicketSection } from './QuiboTicketSection'
import { formatComputerName } from './QuiboTopBar'
import { UsageCost, UsageCount } from './QuiboUsageTable'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import {
  getQuiboEvalsRpc,
  getQuiboUsageRpc,
  startQuiboEvaluationRpc,
  type QuiboNoReport
} from './quibo-runtime-client'
import type { QuiboSourcedTicket, QuiboWorkItemSource } from './quibo-work-items'
import { useQuiboPeriodReport } from './use-quibo-usage'

const RUNNING_REFRESH_MS = 5_000

type ReportProps = {
  ticket: QuiboSourcedTicket
  source: QuiboWorkItemSource
  computer: QuiboPipelineComputer | null
}

const isReachable = (computer: QuiboPipelineComputer | null): boolean =>
  computer?.computer.connection === 'connected' && computer.state !== 'offline'

function NoReport({
  report,
  reachable,
  computerName
}: {
  report: QuiboNoReport | null
  reachable: boolean
  computerName: string
}): React.JSX.Element {
  const t = useTranslate()
  const computer = formatComputerName(computerName)
  if (!reachable) {
    return (
      <QuiboTicketNote>
        {t('quibo.shell.couldNotReach', 'Could not reach {{computer}}', { computer })}
      </QuiboTicketNote>
    )
  }
  if (!report) {
    return <DelayedLoadingStatus label={t('quibo.shell.drawer.loading', 'Loading…')} />
  }
  return (
    <QuiboTicketNote>
      {report.status === 'unavailable'
        ? report.error ||
          t('quibo.shell.drawer.reportUnavailable', 'Could not read this from {{computer}}.', {
            computer
          })
        : report.part === 'engine'
          ? t('quibo.shell.costs.engineNeedsUpdate', 'The engine needs a newer version')
          : t('quibo.shell.costs.computerNeedsUpdate', '{{computer}} needs a newer version', {
              computer
            })}
    </QuiboTicketNote>
  )
}

/** What the ticket's recorded agent sessions used. */
export function QuiboTicketCosts({ ticket, source, computer }: ReportProps): React.JSX.Element {
  const t = useTranslate()
  const reachable = isReachable(computer)
  const report = useQuiboPeriodReport(getQuiboUsageRpc, {
    target: source.target,
    reachable,
    orgName: source.orgName,
    period: 'all',
    // The ticket changes when a session ends.
    refreshCount: Date.parse(ticket.updatedAt)
  })
  const usage = report?.status === 'ready' && report.ticket.find(({ key }) => key === ticket.id)
  return (
    <QuiboTicketSection id="costs" title={t('quibo.shell.factory.tabCosts', 'Costs')}>
      {report?.status !== 'ready' ? (
        <NoReport report={report} reachable={reachable} computerName={source.computerName} />
      ) : usage ? (
        <dl className="flex flex-wrap gap-x-6 gap-y-2 rounded-md border border-border bg-card px-2.5 py-2">
          {[
            {
              label: t('quibo.shell.costs.columnCost', 'Cost (USD)'),
              value: <UsageCost usage={usage} />
            },
            {
              label: t('quibo.shell.costs.columnSessions', 'Sessions'),
              value: <UsageCount value={usage.sessions} />
            },
            {
              label: t('quibo.shell.costs.input', 'Input tokens'),
              value: <UsageCount value={usage.tokens?.input} />
            },
            {
              label: t('quibo.shell.costs.output', 'Output tokens'),
              value: <UsageCount value={usage.tokens?.output} />
            }
          ].map(({ label, value }) => (
            <div key={label}>
              <dt className="text-2xs text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <QuiboTicketNote>
          {t('quibo.shell.drawer.noCosts', 'The engine recorded no agent session for this ticket.')}
        </QuiboTicketNote>
      )}
    </QuiboTicketSection>
  )
}

/** How well the merged change follows the ticket; the engine evaluates only done tickets. */
export function QuiboTicketEvaluationSection({
  ticket,
  source,
  computer
}: ReportProps): React.JSX.Element {
  const t = useTranslate()
  const reachable = isReachable(computer)
  const [rereads, setRereads] = useState(0)
  const report = useQuiboPeriodReport(getQuiboEvalsRpc, {
    target: source.target,
    reachable,
    orgName: source.orgName,
    period: 'all',
    refreshCount: rereads
  })
  const outcome =
    report?.status === 'ready'
      ? report.tickets.find(({ ticketId }) => ticketId === ticket.id)
      : null
  const running = outcome?.evaluationRun?.status === 'running'
  useEffect(() => {
    if (!running) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => setRereads((count) => count + 1),
      intervalMs: RUNNING_REFRESH_MS,
      slowWhileUnfocused: true
    })
  }, [running])
  const snapshot = computer?.snapshot
  return (
    <QuiboTicketSection id="evaluation" title={t('quibo.shell.drawer.evaluation', 'Evaluation')}>
      {report?.status !== 'ready' ? (
        <NoReport report={report} reachable={reachable} computerName={source.computerName} />
      ) : outcome ? (
        <QuiboEvaluationDetails
          outcome={outcome}
          mayStart={
            !snapshot || (snapshot.actorKind === 'person' && snapshot.actorRole !== 'viewer')
          }
          onStart={async (ticketId) => {
            const result = await startQuiboEvaluationRpc(source.target, {
              orgName: source.orgName,
              ticketId
            })
            setRereads((count) => count + 1)
            return result
          }}
        />
      ) : (
        <QuiboTicketNote>
          {t('quibo.shell.drawer.noOutcome', 'The engine has no result for this ticket yet.')}
        </QuiboTicketNote>
      )}
    </QuiboTicketSection>
  )
}
