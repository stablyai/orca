import type React from 'react'
import { Cloud, ExternalLink, FileText, GitBranch, Globe, SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { COLUMNS } from './quibo-pipeline-plugin'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'
import { formatComputerName } from './QuiboTopBar'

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

function LinkAction({
  url,
  onOpenUrl,
  children
}: {
  url: string | null
  onOpenUrl: (url: string) => void
  children: React.ReactNode
}): React.JSX.Element | null {
  return url ? (
    <Button variant="ghost-inset" size="xs-compact" title={url} onClick={() => onOpenUrl(url)}>
      {children}
    </Button>
  ) : null
}

export function StatusText({ cell }: { cell: Cell | null }): React.JSX.Element {
  const t = useTranslate()
  if (!cell) {
    return (
      <span className="text-muted-foreground">
        <span aria-hidden>–</span>
        <span className="sr-only">{t('quibo.shell.factory.notKnown', 'Not known')}</span>
      </span>
    )
  }
  return (
    <span className={cn('inline-flex items-center gap-1.5', cell.className)}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      {cell.label}
    </span>
  )
}

export function Phases({
  phase,
  cancelled,
  waiting
}: Pick<QuiboPipelineRow, 'phase' | 'cancelled' | 'waiting'>): React.JSX.Element {
  const t = useTranslate()
  if (cancelled) {
    return (
      <span className="text-muted-foreground">
        {t('quibo.shell.factory.cancelled', 'Cancelled')}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      {COLUMNS.map(({ id }, index) => (
        <span
          key={id}
          aria-hidden
          className={cn(
            'size-1.5 rounded-full',
            index < phase && 'bg-muted-foreground',
            index === phase && (waiting ? 'bg-status-warning-text' : 'bg-status-success'),
            index > phase && 'border border-muted-foreground/60'
          )}
        />
      ))}
      <span className="ml-1">{pipelinePhaseLabel(COLUMNS[phase].id, t)}</span>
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
  row,
  showComputer,
  selected,
  onOpenUrl,
  onOpenWorkspace,
  onOpenCloudSession,
  onOpenTicket
}: QuiboPipelineRowActions & {
  row: QuiboPipelineRow
  onOpenTicket: (row: QuiboPipelineRow) => void
  showComputer: boolean
  /** Its ticket is open. */
  selected: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { card, workspaceId, cloudSession } = row
  const ci = <StatusText cell={ciCell(card.ci, t)} />
  return (
    <tr
      data-testid="quibo-pipeline-row"
      aria-current={selected || undefined}
      className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/40 aria-[current=true]:bg-accent"
      onClick={(event) => {
        // The title's button is the keyboard's way in; the other buttons keep their own action.
        if (event.target instanceof Element && !event.target.closest('button')) {
          onOpenTicket(row)
        }
      }}
    >
      <td className="max-w-0 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 font-mono text-muted-foreground">{card.id}</span>
          <span className="flex min-w-0 text-[13px]">
            <Button
              variant="link-quiet"
              size="inlineInherit"
              className="min-w-0 shrink"
              title={card.title}
              data-pipeline-ticket={row.key}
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
        {row.branch ? (
          <div className="mt-0.5 flex min-w-0">
            <Branch name={row.branch} url={row.branchUrl} onOpenUrl={onOpenUrl} />
          </div>
        ) : null}
        {card.needsHuman && card.reason ? (
          <div className="mt-0.5 truncate text-2xs text-status-warning-text" title={card.reason}>
            {card.reason}
          </div>
        ) : null}
      </td>
      <td className="px-3 py-2">
        <span className="inline-flex flex-wrap gap-1">
          {row.places.map((place) => (
            <QuiboAgentPlaceBadge key={place} place={place} />
          ))}
          {row.waiting ? <QuiboAgentWaitingBadge /> : null}
        </span>
      </td>
      <td className="px-3 py-2">
        <Phases phase={row.phase} cancelled={row.cancelled} waiting={row.waiting} />
      </td>
      <td className="px-3 py-2">
        {!card.pr ? (
          <StatusText cell={null} />
        ) : row.prUrl ? (
          <LinkButton url={row.prUrl} onOpenUrl={onOpenUrl}>
            {card.pr.label}
          </LinkButton>
        ) : (
          card.pr.label
        )}
      </td>
      <td className="px-3 py-2">
        {row.checksUrl ? (
          <LinkButton url={row.checksUrl} onOpenUrl={onOpenUrl}>
            {ci}
          </LinkButton>
        ) : (
          ci
        )}
      </td>
      <td className="px-3 py-2">
        <StatusText cell={reviewCell(card.review, t)} />
      </td>
      <td className="px-3 py-2">
        <StatusText cell={mergedCell(row.prState, t)} />
      </td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap items-center justify-end gap-1">
          <LinkAction url={row.sourceUrl} onOpenUrl={onOpenUrl}>
            <ExternalLink />
            {t('quibo.shell.factory.openCard', 'Card')}
          </LinkAction>
          <LinkAction url={row.specUrl} onOpenUrl={onOpenUrl}>
            <FileText />
            {t('quibo.shell.factory.openSpec', 'Spec')}
          </LinkAction>
          <LinkAction url={row.previewUrl} onOpenUrl={onOpenUrl}>
            <Globe />
            {t('quibo.shell.factory.openPreview', 'Preview')}
          </LinkAction>
          {workspaceId ? (
            <Button
              variant="ghost-inset"
              size="xs-compact"
              onClick={() => onOpenWorkspace(workspaceId)}
            >
              <SquareTerminal />
              {t('quibo.shell.factory.openTerminal', 'Terminal')}
            </Button>
          ) : null}
          {cloudSession ? (
            <Button
              variant="ghost-inset"
              size="xs-compact"
              onClick={() => onOpenCloudSession(cloudSession)}
            >
              <Cloud />
              {t('quibo.shell.factory.openCloudSession', 'Cloud session')}
            </Button>
          ) : null}
        </div>
      </td>
    </tr>
  )
}
