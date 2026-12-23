import type React from 'react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import type { NotionGetTaskResult, NotionTask } from '../../../../shared/notion/notion-tasks'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import {
  ciCell,
  mergedCell,
  Phases,
  reviewCell,
  StatusText,
  type QuiboPipelineRowActions
} from './QuiboPipelineRow'
import { QuiboTicketNote, QuiboTicketSection, QuiboTicketTime } from './QuiboTicketSection'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboDrawerTicket } from './use-quibo-drawer-ticket'

const GITHUB_REPO = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/

function Stage({
  detail,
  notionTask
}: {
  detail: QuiboDrawerTicket
  notionTask: NotionTask | null
}): React.JSX.Element {
  const t = useTranslate()
  const { ticket, row } = detail
  return (
    <QuiboTicketSection id="stage" title={t('quibo.shell.drawer.stage', 'Stage')}>
      {ticket ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {row ? (
            <Phases
              phase={row.phase}
              cancelled={row.cancelled}
              held={row.held}
              waiting={row.waiting}
            />
          ) : (
            <span>{ticket.status}</span>
          )}
          {row?.waiting ? <QuiboAgentWaitingBadge /> : null}
          {ticket.workflowName ? (
            <span className="font-mono text-2xs text-muted-foreground">{ticket.workflowName}</span>
          ) : null}
        </div>
      ) : null}
      {ticket?.reason && ticket.status !== 'needs-owner' && ticket.status !== 'needs-approval' ? (
        <QuiboTicketNote>{ticket.reason}</QuiboTicketNote>
      ) : null}
      {notionTask ? (
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {notionTask.status ? <Badge variant="compactOutline">{notionTask.status}</Badge> : null}
          {notionTask.priority ? <Badge variant="compactMuted">{notionTask.priority}</Badge> : null}
          {notionTask.assignees.length > 0 ? <span>{notionTask.assignees.join(', ')}</span> : null}
        </div>
      ) : null}
      {notionTask && !ticket ? (
        <QuiboTicketNote>
          {t('quibo.shell.drawer.onlyNotion', 'The engine has no ticket for this card.')}
        </QuiboTicketNote>
      ) : null}
    </QuiboTicketSection>
  )
}

function Agents({
  detail,
  onOpenWorkspace,
  onOpenCloudSession
}: { detail: QuiboDrawerTicket } & QuiboPipelineRowActions): React.JSX.Element {
  const t = useTranslate()
  const { row, claim, claimsRead, computer } = detail
  const machine = computer?.snapshot?.machines.find(({ id }) => id === claim?.machineId)
  const workspaceId = row?.workspaceId ?? null
  const cloudSession = row?.cloudSession ?? null
  const open = t('quibo.shell.drawer.open', 'Open')
  const line = 'flex min-w-0 flex-wrap items-center gap-2'
  return (
    <QuiboTicketSection id="agents" title={t('quibo.shell.nav.agents', 'Agents')}>
      {claim || workspaceId ? (
        <div className={line}>
          <span className="font-medium">
            {claim?.role ||
              (claim
                ? t('quibo.shell.session.agent', 'Agent')
                : t('quibo.shell.drawer.workspace', 'Workspace'))}
          </span>
          {claim ? (
            <span className="truncate text-muted-foreground">
              {formatComputerName(claim.machineName)}
            </span>
          ) : null}
          {machine?.kind || workspaceId ? (
            <QuiboAgentPlaceBadge place={machine?.kind === 'cloud' ? 'cloud' : 'local'} />
          ) : null}
          {row?.waiting ? <QuiboAgentWaitingBadge /> : null}
          {workspaceId ? (
            <Button
              variant="outline"
              size="xs"
              className="ml-auto"
              onClick={() => onOpenWorkspace(workspaceId)}
            >
              {open}
            </Button>
          ) : (
            <span className="ml-auto text-muted-foreground">
              {t('quibo.shell.drawer.noWorkspace', 'No workspace open here')}
            </span>
          )}
        </div>
      ) : null}
      {cloudSession ? (
        <div className={line}>
          <span className="font-medium">
            {t('quibo.shell.factory.openCloudSession', 'Cloud session')}
          </span>
          <QuiboAgentPlaceBadge place="cloud" />
          <Button
            variant="outline"
            size="xs"
            className="ml-auto"
            onClick={() => onOpenCloudSession(cloudSession)}
          >
            {open}
          </Button>
        </div>
      ) : null}
      {!claimsRead && !claim ? (
        <QuiboTicketNote>
          {t('quibo.shell.drawer.agentsUnread', 'Its engine did not say which agent holds it.')}
        </QuiboTicketNote>
      ) : !claim && !workspaceId && !cloudSession ? (
        <QuiboTicketNote>{t('quibo.shell.drawer.noAgent', 'No known agent')}</QuiboTicketNote>
      ) : null}
    </QuiboTicketSection>
  )
}

function PullRequest({
  detail,
  onOpenUrl
}: { detail: QuiboDrawerTicket } & Pick<QuiboPipelineRowActions, 'onOpenUrl'>): React.JSX.Element {
  const t = useTranslate()
  const { row } = detail
  const pr = row?.card.pr
  const repo = GITHUB_REPO.exec(row?.prUrl ?? '')?.[1]
  const url = row?.prUrl
  return (
    <QuiboTicketSection
      id="pull-request"
      title={t('quibo.shell.drawer.pullRequest', 'Pull request')}
    >
      {row && pr ? (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {url ? (
              <Button variant="link" size="inlineText" onClick={() => onOpenUrl(url)}>
                {pr.label}
              </Button>
            ) : (
              <span>{pr.label}</span>
            )}
            {repo ? <span className="truncate text-muted-foreground">{repo}</span> : null}
            <StatusText cell={mergedCell(row.prState, t)} />
          </div>
          <dl className="flex flex-wrap gap-x-6 gap-y-1">
            {[
              [t('quibo.shell.factory.columnCi', 'CI'), ciCell(row.card.ci, t)] as const,
              [
                t('quibo.shell.factory.columnReview', 'Review'),
                reviewCell(row.card.review, t)
              ] as const
            ].map(([label, cell]) => (
              <div key={label} className="flex items-center gap-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>
                  <StatusText cell={cell} />
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : (
        <QuiboTicketNote>
          {t('quibo.shell.drawer.noPullRequest', 'No known pull request')}
        </QuiboTicketNote>
      )}
    </QuiboTicketSection>
  )
}

export type QuiboNotionCard = {
  task: NotionTask
  boardName: string
  /** Null while it is read. */
  result: NotionGetTaskResult | null
  retry: () => void
}

function Description({
  detail,
  card
}: {
  detail: QuiboDrawerTicket
  card: QuiboNotionCard | null
}): React.JSX.Element {
  const t = useTranslate()
  const result = card?.result
  const text = card ? (result?.ok ? result.markdown : '') : (detail.ticket?.body ?? '')
  return (
    <QuiboTicketSection id="description" title={t('quibo.shell.drawer.description', 'Description')}>
      {card && !result ? (
        <DelayedLoadingStatus
          label={t('quibo.shell.drawer.loadingCard', 'Loading the Notion page…')}
        />
      ) : result?.ok === false ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="break-words text-destructive">
            {t(
              'quibo.shell.tasks.previewError',
              'Could not load this ticket preview right now. Try refreshing.'
            )}
          </p>
          <Button variant="outline" size="xs" onClick={card?.retry}>
            {t('quibo.shell.retry', 'Retry')}
          </Button>
        </div>
      ) : text.trim() ? (
        <div className="min-w-0 text-sm break-words">
          <CommentMarkdown content={text} variant="document" expandImages />
        </div>
      ) : (
        <QuiboTicketNote>
          {card
            ? t('quibo.shell.tasks.noDescription', 'No description yet.')
            : t(
                'quibo.shell.tasks.noTicketDescription',
                'No description written for this ticket yet.'
              )}
        </QuiboTicketNote>
      )}
      {card && result?.ok && result.truncated ? (
        <QuiboTicketNote>
          {t(
            'quibo.shell.drawer.truncated',
            'This page is long. Open it in {{place}} to read the rest.',
            { place: card.boardName }
          )}
        </QuiboTicketNote>
      ) : null}
      {detail.ticket ? (
        <p className="flex gap-2 text-2xs text-muted-foreground">
          {t('quibo.shell.drawer.updated', 'Last change')}
          <QuiboTicketTime at={detail.ticket.updatedAt} />
        </p>
      ) : null}
    </QuiboTicketSection>
  )
}

/** What the drawer shows before it is expanded. */
export function QuiboTicketSummary({
  detail,
  card,
  ...actions
}: {
  detail: QuiboDrawerTicket
  card: QuiboNotionCard | null
} & QuiboPipelineRowActions): React.JSX.Element {
  return (
    <>
      <Stage
        detail={detail}
        notionTask={card ? (card.result?.ok ? card.result.task : card.task) : null}
      />
      {detail.ticket ? (
        <>
          <Agents detail={detail} {...actions} />
          <PullRequest detail={detail} onOpenUrl={actions.onOpenUrl} />
        </>
      ) : null}
      <Description detail={detail} card={card} />
    </>
  )
}
