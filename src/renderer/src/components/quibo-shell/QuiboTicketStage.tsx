import type React from 'react'
import { ChevronRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { NotionTask } from '../../../../shared/notion/notion-tasks'
import type { QuiboTicketSteps } from '../../../../shared/quibo/ticket-steps'
import { pipelineGroupLabel } from './QuiboPipelineCells'
import { Phases, phaseStepLabel, pipelinePhaseLabel, StatusText } from './QuiboPipelineRow'
import {
  externalPhaseLabel,
  QuiboExternalMark,
  QuiboExternalTicketDetails
} from './QuiboExternalTicket'
import { QuiboHeldTicketMark } from './QuiboHeldTicketMark'
import { QuiboTicketNote, QuiboTicketPill, QuiboTicketSection } from './QuiboTicketSection'
import { formatComputerName } from './QuiboTopBar'
import { COLUMNS, pipelinePhases } from './quibo-pipeline-plugin'
import type { PipelineGroup } from './quibo-pipeline-status'
import type { QuiboDrawerTicket } from './use-quibo-drawer-ticket'

const GROUP_TONES: Record<PipelineGroup, string> = {
  running: 'text-status-success',
  'needs-review': 'text-status-warning-text',
  stuck: 'text-destructive',
  merged: 'text-status-success'
}

/** The same status as text, for the full view. */
export function ticketStatusLabel(
  row: QuiboDrawerTicket['row'],
  status: string,
  t: Translate
): string {
  if (row?.external) {
    return externalPhaseLabel(row.external.phase, t)
  }
  if (row?.held) {
    return t('quibo.shell.heldTicket', 'Waiting for Launch')
  }
  return row && !row.cancelled ? pipelinePhaseLabel(COLUMNS[row.phase].id, t) : status
}

/** The ticket's status in the Pipeline's own words. */
export function QuiboTicketStatus({
  detail: { row }
}: {
  detail: Pick<QuiboDrawerTicket, 'row'>
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!row) {
    return null
  }
  if (row.external) {
    return <QuiboExternalMark work={row.external} withPhase />
  }
  if (row.held && !row.cancelled) {
    return <QuiboHeldTicketMark />
  }
  const cell =
    row.group && !row.cancelled
      ? { label: pipelineGroupLabel(row.group, t), className: GROUP_TONES[row.group] }
      : {
          label: row.cancelled
            ? t('quibo.shell.factory.cancelled', 'Cancelled')
            : pipelinePhaseLabel(COLUMNS[row.phase].id, t),
          className: 'text-muted-foreground'
        }
  return (
    <QuiboTicketPill>
      <StatusText cell={cell} />
    </QuiboTicketPill>
  )
}

type Tone = 'normal' | 'waiting' | 'stuck'

function StageSteps({
  names,
  place,
  over,
  tone
}: {
  names: readonly string[]
  /** Null when no step is known to be the current one. */
  place: number | null
  /** The ticket goes no further, so nothing is current or ahead. */
  over: boolean
  tone: Tone
}): React.JSX.Element {
  const t = useTranslate()
  // Two steps may share a name.
  const items = names.map((name, index) => ({ id: `${index} ${name}`, name, index }))
  return (
    <ol data-ticket-steps="" className="flex flex-wrap items-center gap-1">
      {items.map(({ id, name, index }) => {
        const passed = place !== null && index < place
        const current = !over && index === place
        const stuck = current && tone === 'stuck'
        return (
          <li
            key={id}
            aria-current={current ? 'step' : undefined}
            data-stuck={stuck || undefined}
            className="flex min-w-0 items-center gap-1"
          >
            {index > 0 ? (
              <ChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            ) : null}
            <span
              className={cn(
                'inline-flex min-w-0 items-center gap-1.5 rounded-md border px-1.5 py-0.5',
                stuck
                  ? 'border-destructive/40 bg-destructive/10 font-medium text-destructive'
                  : current
                    ? 'border-ring bg-accent font-semibold text-accent-foreground'
                    : 'border-border/60 text-muted-foreground'
              )}
            >
              {place === null && over ? null : (
                <span
                  aria-hidden
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    stuck
                      ? 'bg-destructive'
                      : current
                        ? tone === 'waiting'
                          ? 'bg-status-warning-text'
                          : 'bg-foreground'
                        : passed
                          ? 'bg-status-success'
                          : 'border border-muted-foreground/60'
                  )}
                />
              )}
              <span aria-hidden={passed || !over || undefined} className="wrap-anywhere">
                {name}
              </span>
              {passed || !over ? (
                <span className="sr-only">
                  {phaseStepLabel(name, passed ? -1 : current ? 0 : 1, t)}
                </span>
              ) : null}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

function stepsNote(
  steps: QuiboTicketSteps,
  computerName: string | undefined,
  t: Translate
): string {
  switch (steps.status) {
    case 'ready':
      return t(
        'quibo.shell.drawer.stepUnknown',
        'Its workflow has these steps: {{steps}}. The engine does not say which one it is at.',
        { steps: steps.steps.map(({ name }) => name).join(' › ') }
      )
    case 'needs-update':
      return t('quibo.shell.costs.computerNeedsUpdate', '{{computer}} needs a newer version', {
        computer: formatComputerName(computerName ?? '')
      })
    case 'unavailable':
      return t(
        'quibo.shell.drawer.stepsUnread',
        'Could not read the steps of its workflow, so this shows its phase.'
      )
  }
}

function TicketStage({
  detail: { ticket, row },
  steps
}: {
  detail: QuiboDrawerTicket
  steps: QuiboTicketSteps | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!ticket) {
    return null
  }
  if (row?.external) {
    return (
      <>
        <span>{externalPhaseLabel(row.external.phase, t)}</span>
        <QuiboExternalTicketDetails ticket={ticket} />
      </>
    )
  }
  const { status, reason } = ticket
  const over = status === 'done' || status === 'cancelled'
  const stuck = status === 'needs-owner'
  const tone: Tone = stuck ? 'stuck' : row?.waiting ? 'waiting' : 'normal'
  const ready = steps?.status === 'ready' ? steps : null
  // A ticket that never ran, or is over, needs no current step.
  const neverRan = status === 'open' && !ticket.lastRun
  const phases = row ? pipelinePhases(row) : []
  const showsSteps = ready && (ready.place !== null || over || neverRan)
  return (
    <>
      {showsSteps ? (
        <StageSteps
          names={ready.steps.map(({ name }) => name)}
          place={ready.place}
          over={over}
          tone={tone}
        />
      ) : !steps && ticket.workflowName && ticket.source ? (
        <DelayedLoadingStatus label={t('quibo.shell.drawer.loading', 'Loading…')} />
      ) : row?.cancelled ? (
        <Phases row={row} />
      ) : row ? (
        <StageSteps
          names={phases.map(({ id }) => pipelinePhaseLabel(id, t))}
          place={phases.findIndex(({ index }) => index === row.phase)}
          over={false}
          tone={tone}
        />
      ) : (
        <span>{status}</span>
      )}
      {stuck ? (
        <p
          data-ticket-stuck=""
          className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 break-words text-destructive"
        >
          {reason || t('quibo.shell.factory.stuckNoReason', 'The engine gave no reason.')}
        </p>
      ) : reason && status !== 'needs-approval' ? (
        <QuiboTicketNote>{reason}</QuiboTicketNote>
      ) : null}
      <QuiboExternalTicketDetails ticket={ticket} />
      {steps && !showsSteps && !over ? (
        <QuiboTicketNote>{stepsNote(steps, ticket.source?.computerName, t)}</QuiboTicketNote>
      ) : null}
    </>
  )
}

/** The workflow's steps with the current one marked; the Pipeline's phases where they are unknown. */
export function QuiboTicketStage({
  detail,
  steps,
  notionTask
}: {
  detail: QuiboDrawerTicket
  steps: QuiboTicketSteps | null
  notionTask: NotionTask | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <QuiboTicketSection id="stage" title={t('quibo.shell.drawer.stage', 'Stage')}>
      <TicketStage detail={detail} steps={steps} />
      {notionTask ? (
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {notionTask.status ? <Badge variant="compactOutline">{notionTask.status}</Badge> : null}
          {notionTask.priority ? <Badge variant="compactMuted">{notionTask.priority}</Badge> : null}
          {notionTask.assignees.length > 0 ? <span>{notionTask.assignees.join(', ')}</span> : null}
        </div>
      ) : null}
      {notionTask && !detail.ticket ? (
        <QuiboTicketNote>
          {t('quibo.shell.drawer.onlyNotion', 'The engine has no ticket for this card.')}
        </QuiboTicketNote>
      ) : null}
    </QuiboTicketSection>
  )
}
