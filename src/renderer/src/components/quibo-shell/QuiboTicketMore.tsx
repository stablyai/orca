import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { extractRelatedLinks } from '../task-page/split-list/task-split-list-model'
import type { QuiboTicketSteps } from '../../../../shared/quibo/ticket-steps'
import type { Worktree } from '../../../../shared/worktree/types'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'
import type { QuiboPipelineRowActions } from './QuiboPipelineRow'
import { QuiboTicketNote, QuiboTicketSection, QuiboTicketTime } from './QuiboTicketSection'
import { QuiboTicketDescription, type QuiboNotionCard } from './QuiboTicketDescription'
import type { QuiboDrawerTicket } from './use-quibo-drawer-ticket'

function Links({
  detail,
  card,
  onOpenUrl
}: {
  detail: QuiboDrawerTicket
  card: QuiboNotionCard | null
  onOpenUrl: (url: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { row, ticket } = detail
  const cardUrl = card?.task.url || row?.sourceUrl
  const known: [string, string | null | undefined, string?][] = [
    [t('quibo.shell.factory.openCard', 'Card'), cardUrl],
    [t('quibo.shell.factory.openSpec', 'Spec'), row?.specUrl],
    [t('quibo.shell.drawer.branch', 'Branch'), row?.branchUrl, row?.branch ?? undefined],
    [t('quibo.shell.drawer.pullRequest', 'Pull request'), row?.prUrl, row?.card.pr?.label],
    [t('quibo.shell.drawer.ciRun', 'CI run'), row?.checksUrl],
    [t('quibo.shell.factory.openPreview', 'Preview'), row?.previewUrl]
  ]
  const text = card?.result?.ok ? card.result.markdown : (ticket?.body ?? '')
  const listed = new Set(known.map(([, url]) => url))
  const related = extractRelatedLinks(text).filter(({ url }) => !listed.has(url))
  const links = [
    ...known,
    ...related.map(({ label, url }): [string, string, string] => [
      t('quibo.shell.drawer.related', 'Related'),
      url,
      label
    ])
  ].filter((link): link is [string, string, string?] => Boolean(link[1]))
  const unpushed = row?.branch && !row.branchUrl ? row.branch : null
  return (
    <QuiboTicketSection id="links" title={t('quibo.shell.factory.columnLinks', 'Links')}>
      {links.length > 0 || unpushed ? (
        <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          {links.map(([label, url, name]) => (
            <div key={`${label}\n${url}`} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="flex min-w-0">
                <Button
                  variant="link"
                  size="inlineText"
                  className="max-w-full min-w-0"
                  title={url}
                  onClick={() => onOpenUrl(url)}
                >
                  <span className="truncate text-xs font-normal">{name ?? url}</span>
                </Button>
              </dd>
            </div>
          ))}
          {unpushed ? (
            <>
              <dt className="text-muted-foreground">{t('quibo.shell.drawer.branch', 'Branch')}</dt>
              <dd className="truncate font-mono text-2xs" title={unpushed}>
                {unpushed}
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <QuiboTicketNote>{t('quibo.shell.drawer.noLinks', 'No known links')}</QuiboTicketNote>
      )}
    </QuiboTicketSection>
  )
}

function events(
  { ticket, claim, approvals, row }: QuiboDrawerTicket,
  steps: QuiboTicketSteps | null,
  t: Translate
) {
  const cloud = row?.cloudSession
  const known: [string, string | null | undefined][] = [
    [t('quibo.shell.drawer.created', 'Ticket created'), ticket?.createdAt],
    [
      t('quibo.shell.drawer.claimed', 'Taken by {{agent}} on {{computer}}', {
        agent: claim?.role || t('quibo.shell.session.agent', 'Agent'),
        computer: claim?.machineName ?? ''
      }),
      claim?.claimedAt
    ],
    [t('quibo.shell.drawer.cloudStarted', 'Cloud session recorded'), cloud?.recordedAt],
    ...approvals.map((approval): [string, string] => [
      t('quibo.shell.drawer.asked', 'Asked for approval: {{summary}}', {
        summary: approval.summary
      }),
      approval.createdAt
    ]),
    ...(steps?.status === 'ready'
      ? steps.moves.map(({ at, text }): [string, string] => [text, at])
      : []),
    [t('quibo.shell.drawer.merged', 'Pull request merged'), ticket?.facts?.mergedAt],
    [t('quibo.shell.drawer.updated', 'Last change'), ticket?.updatedAt]
  ]
  return known
    .filter((event): event is [string, string] => !Number.isNaN(Date.parse(event[1] ?? '')))
    .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
}

function Activity({
  detail,
  steps
}: {
  detail: QuiboDrawerTicket
  steps: QuiboTicketSteps | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <QuiboTicketSection id="activity" title={t('quibo.shell.drawer.activity', 'Full activity')}>
      <ol className="flex flex-col gap-1.5">
        {events(detail, steps, t).map(([label, at]) => (
          <li
            key={`${label}\n${at}`}
            className="flex items-baseline justify-between gap-4 rounded-md border border-border bg-card px-2.5 py-1.5"
          >
            <span className="min-w-0 break-words">{label}</span>
            <QuiboTicketTime at={at} />
          </li>
        ))}
      </ol>
    </QuiboTicketSection>
  )
}

function Runs({
  detail,
  worktreesByRepo,
  onOpenWorkspace,
  onOpenCloudSession
}: {
  detail: QuiboDrawerTicket
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
} & QuiboPipelineRowActions): React.JSX.Element | null {
  const t = useTranslate()
  const workspaceId = detail.row?.workspaceId
  const workspace = workspaceId
    ? Object.values(worktreesByRepo)
        .flat()
        .find(({ id }) => id === workspaceId)
    : undefined
  const cloud = detail.row?.cloudSession
  const runs = [
    ...(workspace
      ? [
          {
            id: workspace.id,
            name: workspace.displayName || workspace.path,
            hint: workspace.path,
            place: 'local' as const,
            onOpen: () => onOpenWorkspace(workspace.id)
          }
        ]
      : []),
    ...(cloud
      ? [
          {
            id: cloud.id,
            name: cloud.id,
            hint: [cloud.repo, cloud.branch].filter(Boolean).join(' · '),
            place: 'cloud' as const,
            onOpen: () => onOpenCloudSession(cloud)
          }
        ]
      : [])
  ]
  return (
    <QuiboTicketSection id="runs" title={t('quibo.shell.drawer.runs', 'Runs')} count={runs.length}>
      {runs.length === 0 ? (
        <QuiboTicketNote>
          {t('quibo.shell.drawer.noRuns', 'No open workspace or known cloud session')}
        </QuiboTicketNote>
      ) : (
        <ul className="flex flex-col gap-2">
          {runs.map(({ id, name, hint, place, onOpen }) => (
            <li
              key={id}
              className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-card px-2.5 py-2"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{name}</span>
                <span className="block truncate text-2xs text-muted-foreground" title={hint}>
                  {hint}
                </span>
              </span>
              <QuiboAgentPlaceBadge place={place} />
              <Button variant="outline" size="xs" onClick={onOpen}>
                {place === 'cloud'
                  ? t('quibo.shell.factory.openCloudSession', 'Cloud session')
                  : t('quibo.shell.factory.openTerminal', 'Terminal')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </QuiboTicketSection>
  )
}

/** What expanding the drawer adds, from data the app already holds. */
export function QuiboTicketMore({
  detail,
  steps,
  card,
  worktreesByRepo,
  ...actions
}: {
  detail: QuiboDrawerTicket
  steps: QuiboTicketSteps | null
  card: QuiboNotionCard | null
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
} & QuiboPipelineRowActions): React.JSX.Element {
  return (
    <>
      <QuiboTicketDescription detail={detail} card={card} />
      <Links detail={detail} card={card} onOpenUrl={actions.onOpenUrl} />
      {detail.ticket ? (
        <>
          <Activity detail={detail} steps={steps} />
          <Runs detail={detail} worktreesByRepo={worktreesByRepo} {...actions} />
        </>
      ) : null}
    </>
  )
}
