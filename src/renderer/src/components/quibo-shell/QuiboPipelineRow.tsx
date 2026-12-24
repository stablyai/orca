import type React from 'react'
import { Cloud, ExternalLink, FileText, GitBranch, Globe, SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { COLUMNS, pipelinePhases } from './quibo-pipeline-plugin'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'
import { TimeAgo } from './QuiboHealthTables'
import { QuiboPipelineActivity } from './QuiboPipelineActivity'
import { PipelineGap, WorkflowType } from './QuiboPipelineCells'
import type { QuiboPipelineListKind } from './QuiboPipelineNotices'
import { externalPhaseLabel, QuiboExternalMark } from './QuiboExternalTicket'
import { QuiboHeldTicketMark } from './QuiboHeldTicketMark'
import { formatComputerName } from './QuiboTopBar'
import { NotKnown } from './QuiboUsageTable'

export type QuiboPipelineRowActions = {
  onOpenUrl: (url: string) => void
  onOpenWorkspace: (workspaceId: string) => void
  onOpenCloudSession: (session: QuiboCloudSession) => void
}

type Cell = { label: string; className: string }

const SUCCESS = 'text-status-success'
const WARNING = 'text-status-warning-text'
const DANGER = 'text-destructive'
const NEUTRAL = 'text-muted-foreground'

export function pipelinePhaseLabel(id: string, t: Translate): string {
  switch (id) {
    case 'queued':
      return t('quibo.shell.factory.phaseQueued', 'Queued')
    case 'spec':
      return t('quibo.shell.factory.phaseSpec', 'Spec')
    case 'in-progress':
      return t('quibo.shell.factory.phaseInProgress', 'In progress')
    case 'review':
      return t('quibo.shell.factory.phaseReview', 'Review')
    case 'done':
      return t('quibo.shell.factory.phaseDone', 'Done')
    default:
      return id
  }
}

export function ciCell(ci: QuiboPipelineRow['card']['ci'], t: Translate): Cell | null {
  switch (ci) {
    case 'passing':
      return { label: t('quibo.shell.factory.ciPassing', 'Passing'), className: SUCCESS }
    case 'failing':
      return { label: t('quibo.shell.factory.ciFailing', 'Failing'), className: DANGER }
    case 'pending':
      return { label: t('quibo.shell.factory.ciRunning', 'Running'), className: WARNING }
    case null:
    case undefined:
      return null
  }
}

export function reviewCell(review: QuiboPipelineRow['card']['review'], t: Translate): Cell | null {
  switch (review) {
    case 'approved':
      return { label: t('quibo.shell.factory.reviewApproved', 'Approved'), className: SUCCESS }
    case 'changes':
      return { label: t('quibo.shell.factory.reviewChanges', 'Changes'), className: DANGER }
    case 'pending':
      return { label: t('quibo.shell.factory.reviewWaiting', 'Waiting'), className: WARNING }
    case null:
    case undefined:
      return null
  }
}

export function mergedCell(state: QuiboPipelineRow['prState'], t: Translate): Cell | null {
  switch (state) {
    case 'merged':
      return { label: t('quibo.shell.factory.prMerged', 'Merged'), className: SUCCESS }
    case 'open':
      return { label: t('quibo.shell.factory.prOpen', 'Open'), className: NEUTRAL }
    case 'draft':
      return { label: t('quibo.shell.factory.prDraft', 'Draft'), className: NEUTRAL }
    case 'closed':
      return { label: t('quibo.shell.factory.prClosed', 'Closed'), className: NEUTRAL }
    case null:
      return null
  }
}

function LinkButton({
  url,
  onOpenUrl,
  children
}: {
  url: string
  onOpenUrl: (url: string) => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Button variant="link" size="inlineText" className="max-w-full" onClick={() => onOpenUrl(url)}>
      {children}
    </Button>
  )
}

function RowAction({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost-inset" size="icon-xs" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function StatusText({ cell }: { cell: Cell | null }): React.JSX.Element {
  if (!cell) {
    return <NotKnown />
  }
  return (
    <span className={cn('inline-flex items-center gap-1.5', cell.className)}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      {cell.label}
    </span>
  )
}

export function phaseStepLabel(phase: string, distance: number, t: Translate): string {
  if (distance === 0) {
    return t('quibo.shell.factory.phaseNow', '{{phase}}: now', { phase })
  }
  return distance < 0
    ? t('quibo.shell.factory.phasePassed', '{{phase}}: passed', { phase })
    : t('quibo.shell.factory.phaseAhead', '{{phase}}: not reached', { phase })
}

export function Phases({
  row
}: {
  row: Pick<
    QuiboPipelineRow,
    'phase' | 'workflowName' | 'prState' | 'cancelled' | 'held' | 'waiting' | 'external'
  >
}): React.JSX.Element {
  const t = useTranslate()
  const { phase, cancelled, held, waiting, external } = row
  if (cancelled) {
    return (
      <span className="text-muted-foreground">
        {t('quibo.shell.factory.cancelled', 'Cancelled')}
      </span>
    )
  }
  if (held) {
    return <QuiboHeldTicketMark />
  }
  if (external?.phase === 'unknown') {
    return <NotKnown />
  }
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <ol className="inline-flex items-center gap-1">
        {pipelinePhases(row).map(({ id, index }) => (
          <li
            key={id}
            aria-current={index === phase ? 'step' : undefined}
            className={cn(
              'size-1.5 rounded-full',
              index < phase && 'bg-muted-foreground',
              index === phase && (waiting ? 'bg-status-warning-text' : 'bg-status-success'),
              index > phase && 'border border-muted-foreground/60'
            )}
          >
            <span className="sr-only">
              {phaseStepLabel(pipelinePhaseLabel(id, t), index - phase, t)}
            </span>
          </li>
        ))}
      </ol>
      <span aria-hidden={!external || undefined}>
        {external
          ? externalPhaseLabel(external.phase, t)
          : pipelinePhaseLabel(COLUMNS[phase].id, t)}
      </span>
    </span>
  )
}

function Branch({
  name,
  url,
  onOpenUrl
}: {
  name: string
  url: string | null
  onOpenUrl: (url: string) => void
}): React.JSX.Element {
  const label = (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 font-mono text-2xs font-normal text-muted-foreground">
      <GitBranch className="size-3 shrink-0" />
      <span className="truncate" title={name}>
        {name}
      </span>
    </span>
  )
  return url ? (
    <LinkButton url={url} onOpenUrl={onOpenUrl}>
      {label}
    </LinkButton>
  ) : (
    label
  )
}

/** The ticket's own button, which opens it and takes the focus back. */
export const pipelineTicketElement = (key: string): HTMLElement | null =>
  document.querySelector(`[data-pipeline-ticket="${CSS.escape(key)}"]`)

export function QuiboPipelineRowView({
  kind,
  row,
  showComputer,
  selected,
  onOpenUrl,
  onOpenWorkspace,
  onOpenCloudSession,
  onOpenTicket
}: QuiboPipelineRowActions & {
  kind: QuiboPipelineListKind
  row: QuiboPipelineRow
  onOpenTicket: (row: QuiboPipelineRow) => void
  showComputer: boolean
  /** Its ticket is open. */
  selected: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { card, workspaceId, cloudSession } = row
  const run = kind === 'runs' ? row.run : null
  const places = run ? (run.place ? [run.place] : []) : row.places
  const links = [
    {
      label: t('quibo.shell.factory.openCard', 'Card'),
      url: row.sourceUrl,
      icon: <ExternalLink />
    },
    { label: t('quibo.shell.factory.openSpec', 'Spec'), url: row.specUrl, icon: <FileText /> },
    {
      label: t('quibo.shell.factory.openPreview', 'Preview'),
      url: row.previewUrl,
      icon: <Globe />
    }
  ]
  const ciStatus = ciCell(card.ci, t)
  const review = reviewCell(card.review, t)
  const ci = ciStatus ? <StatusText cell={ciStatus} /> : <PipelineGap gap={row.gaps.ci} />
  return (
    <tr
      data-testid="quibo-pipeline-row"
      data-activity-inbox-key={row.key}
      aria-current={selected || undefined}
      className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/40 has-[[data-pipeline-ticket]:focus-visible]:bg-accent/60 aria-[current=true]:bg-accent"
      onClick={(event) => {
        // The title's button is the keyboard's way in; the other buttons keep their own action.
        if (event.target instanceof Element && !event.target.closest('button')) {
          onOpenTicket(row)
        }
      }}
    >
      <td className="max-w-0 py-2 pr-2 pl-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-mono text-muted-foreground">{card.id}</span>
          <span className="flex min-w-0 text-[13px]">
            <Button
              variant="link-quiet"
              size="inlineInherit"
              className="min-w-0 shrink"
              title={card.title}
              data-pipeline-ticket={row.key}
              data-activity-inbox-row-button=""
              onClick={() => onOpenTicket(row)}
            >
              <span className="truncate">{card.title}</span>
            </Button>
          </span>
          {showComputer && row.computerName ? (
            <span className="shrink-0 text-2xs text-muted-foreground">
              {formatComputerName(row.computerName)}
            </span>
          ) : null}
        </div>
        {run ? (
          <div className="mt-0.5 truncate text-2xs text-muted-foreground">
            {t('quibo.shell.drawer.claimed', 'Taken by {{agent}} on {{computer}}', {
              agent: run.role || t('quibo.shell.session.agent', 'Agent'),
              computer: formatComputerName(run.machineName)
            })}
          </div>
        ) : null}
        {row.group === 'running' && workspaceId ? (
          <QuiboPipelineActivity workspaceId={workspaceId} lastActivityAt={row.lastActivityAt} />
        ) : null}
        {row.branch ? (
          <div className="mt-0.5 flex min-w-0">
            <Branch name={row.branch} url={row.branchUrl} onOpenUrl={onOpenUrl} />
          </div>
        ) : null}
        {card.needsHuman && card.reason ? (
          <div className="mt-0.5 truncate text-2xs text-status-warning-text" title={card.reason}>
            {card.reason}
          </div>
        ) : row.waitReason ? (
          <div className="mt-0.5 truncate text-2xs text-muted-foreground" title={row.waitReason}>
            {row.waitReason}
          </div>
        ) : null}
      </td>
      <td className="px-2 py-2">
        <WorkflowType name={row.workflowName} />
      </td>
      <td className="px-2 py-2">
        <Phases row={row} />
      </td>
      <td className="px-2 py-2">
        <span className="inline-flex flex-wrap gap-1">
          {places.map((place) => (
            <QuiboAgentPlaceBadge key={place} place={place} />
          ))}
          {row.external ? <QuiboExternalMark work={row.external} /> : null}
          {places.length === 0 && !row.external ? (
            <PipelineGap gap={run ? null : row.gaps.agent} />
          ) : null}
          {row.waiting ? <QuiboAgentWaitingBadge /> : null}
        </span>
      </td>
      <td className="px-2 py-2">
        {card.pr ? (
          <span className="flex flex-col items-start gap-0.5">
            {row.prUrl ? (
              <LinkButton url={row.prUrl} onOpenUrl={onOpenUrl}>
                {card.pr.label}
              </LinkButton>
            ) : (
              card.pr.label
            )}
            {row.prState ? (
              <StatusText cell={mergedCell(row.prState, t)} />
            ) : (
              <span className="text-muted-foreground">
                {t('quibo.shell.factory.prStateUnknown', 'State not known')}
              </span>
            )}
          </span>
        ) : (
          <PipelineGap gap={row.gaps.pr} />
        )}
      </td>
      <td className="px-2 py-2">
        {row.checksUrl ? (
          <LinkButton url={row.checksUrl} onOpenUrl={onOpenUrl}>
            {ci}
          </LinkButton>
        ) : (
          ci
        )}
      </td>
      <td className="px-2 py-2">
        {review ? <StatusText cell={review} /> : <PipelineGap gap={row.gaps.review} />}
      </td>
      <td className="px-2 py-2 whitespace-nowrap">
        <TimeAgo at={run ? run.startedAt : row.createdAt} />
      </td>
      <td className="px-2 py-2">
        <div className="flex flex-wrap items-center justify-end">
          {links.map(({ label, url, icon }) =>
            url ? (
              <RowAction key={label} label={label} onClick={() => onOpenUrl(url)}>
                {icon}
              </RowAction>
            ) : null
          )}
          {workspaceId ? (
            <RowAction
              label={t('quibo.shell.factory.openTerminal', 'Terminal')}
              onClick={() => onOpenWorkspace(workspaceId)}
            >
              <SquareTerminal />
            </RowAction>
          ) : null}
          {cloudSession ? (
            <RowAction
              label={t('quibo.shell.factory.openCloudSession', 'Cloud session')}
              onClick={() => onOpenCloudSession(cloudSession)}
            >
              <Cloud />
            </RowAction>
          ) : null}
        </div>
      </td>
    </tr>
  )
}
