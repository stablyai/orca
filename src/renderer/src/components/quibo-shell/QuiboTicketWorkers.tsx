import type React from 'react'
import { useState } from 'react'
import { ChevronRight, ExternalLink, SquareTerminal } from 'lucide-react'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import { getOrcaStatusLabel } from './orca-status-labels'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { QuiboAgentsNote, QuiboAgentsSection } from './QuiboAgentsSection'
import { cloudSessionStatusLabel } from './quibo-cloud-session-status'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import type { QuiboComputerOption } from './quibo-shell-types'
import type { QuiboTicketGroup, QuiboTicketWorker } from './quibo-ticket-workers'

export type QuiboWorkerActions = {
  onOpenSession: (id: string) => void
  onOpenCloudSession: (session: QuiboCloudSession) => void
  onTeleport: (session: QuiboCloudSession, computer: QuiboComputerOption) => void
}

const PREVIEW_COUNT = 8

function SessionStatus({ sessionId }: { sessionId: string }): React.JSX.Element {
  const status = useWorktreeActivityStatus(sessionId)
  return (
    <span className="inline-flex items-center gap-1.5">
      <StatusIndicator status={status} aria-hidden />
      {getWorktreeStatusLabel(status)}
    </span>
  )
}

function WorkerStatus({
  worker,
  t
}: {
  worker: QuiboTicketWorker
  t: Translate
}): React.JSX.Element | null {
  const { claim, session, cloud } = worker
  if (worker.waiting) {
    return <QuiboAgentWaitingBadge />
  }
  if (claim) {
    return <span>{getOrcaStatusLabel(claim.status, t)}</span>
  }
  if (session) {
    return <SessionStatus sessionId={session.id} />
  }
  if (cloud) {
    const { status, prNumber } = cloud.session
    return (
      <span>
        {cloudSessionStatusLabel(status, t)}
        {prNumber === null ? null : ` · #${prNumber}`}
      </span>
    )
  }
  return null
}

function WorkerRow({
  worker,
  onOpenSession,
  onOpenCloudSession,
  onTeleport
}: { worker: QuiboTicketWorker } & QuiboWorkerActions): React.JSX.Element {
  const t = useTranslate()
  const { claim, session, cloud } = worker
  const role = claim ? claim.role || t('quibo.shell.session.agent', 'Agent') : null
  const name = session?.label ?? (cloud ? (cloud.session.branch ?? cloud.session.id) : (role ?? ''))
  const facts = [
    session && role ? role : null,
    session?.subtitle ?? cloud?.session.projectPath.split(/[\\/]/).findLast(Boolean) ?? null,
    worker.computerName,
    worker.ownerUnknown ? t('quibo.shell.agents.ownerUnknown', 'Organisation not known') : null,
    worker.ownerUnknown ? cloud?.session.ticket : null,
    cloud && !cloud.session.branch ? t('quibo.shell.cloud.noBranch', 'No branch found') : null
  ].filter(Boolean)
  return (
    <li
      data-testid="quibo-ticket-worker"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5"
    >
      <div className="min-w-48 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px]" title={name}>
            {name}
          </span>
          {worker.place ? <QuiboAgentPlaceBadge place={worker.place} /> : null}
        </div>
        <div className="mt-0.5 truncate text-xs text-muted-foreground">{facts.join(' · ')}</div>
        {claim && !session ? (
          <div className="mt-0.5 text-xs text-muted-foreground">
            {t('quibo.shell.agents.noWorkspace', 'No open workspace of this agent was found here.')}
          </div>
        ) : null}
      </div>
      <div className="flex min-w-28 items-center text-xs text-muted-foreground">
        <WorkerStatus worker={worker} t={t} />
      </div>
      <div className="flex items-center gap-1.5">
        {session ? (
          <Button
            variant="outline"
            size="xs"
            data-quibo-open-session={session.id}
            onClick={() => onOpenSession(session.id)}
          >
            {session.live ? <SquareTerminal /> : null}
            {session.live
              ? t('quibo.shell.agents.openTerminal', 'Open terminal')
              : t('quibo.shell.cloud.open', 'Open')}
          </Button>
        ) : null}
        {cloud ? (
          <>
            <Button variant="outline" size="xs" onClick={() => onOpenCloudSession(cloud.session)}>
              <ExternalLink />
              {t('quibo.shell.cloud.open', 'Open')}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onTeleport(cloud.session, cloud.computer)}
            >
              <SquareTerminal />
              {t('quibo.shell.cloud.teleport', 'Teleport')}
            </Button>
          </>
        ) : null}
      </div>
    </li>
  )
}

function WorkerList({
  workers,
  ...actions
}: { workers: readonly QuiboTicketWorker[] } & QuiboWorkerActions): React.JSX.Element {
  const t = useTranslate()
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? workers : workers.slice(0, PREVIEW_COUNT)
  const hiddenCount = workers.length - shown.length
  return (
    <>
      <ul className="divide-y divide-border">
        {shown.map((worker) => (
          <WorkerRow key={worker.key} worker={worker} {...actions} />
        ))}
      </ul>
      {hiddenCount > 0 ? (
        <div className="border-t border-border px-2 py-1.5">
          <Button variant="ghost" size="xs" onClick={() => setShowAll(true)}>
            {t('quibo.shell.cloud.showMore', 'Show {{count}} more', { count: hiddenCount })}
          </Button>
        </div>
      ) : null}
    </>
  )
}

/** An open workspace where nothing runs stays reachable but is no agent at work. */
const isAtWork = ({ claim, cloud, session, waiting }: QuiboTicketWorker): boolean =>
  waiting || claim !== null || cloud !== null || session?.agent === true

function TicketRow({
  group,
  ...actions
}: { group: QuiboTicketGroup } & QuiboWorkerActions): React.JSX.Element {
  const t = useTranslate()
  const { ticket, workers } = group
  const places = (['local', 'cloud'] as const).filter((place) =>
    workers.some((worker) => worker.place === place)
  )
  const cloudCount = workers.filter(({ cloud }) => cloud).length
  const agentCount = workers.filter(isAtWork).length - cloudCount
  const waitingCount = workers.filter((worker) => worker.waiting).length
  return (
    <Collapsible asChild>
      <li data-testid="quibo-ticket-group" data-ticket={group.id}>
        <CollapsibleTrigger variant="full-bleed-row">
          <span className="flex min-w-0 flex-1 items-center gap-2.5 px-3.5 py-0.5 font-normal">
            <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{group.id}</span>
            <span
              className="min-w-0 flex-1 truncate text-[13px] font-medium"
              title={group.title ?? undefined}
            >
              {group.title ?? workers.find(({ session }) => session)?.session?.label ?? (
                <span className="font-normal text-muted-foreground">
                  {t('quibo.shell.agents.ticketNotListed', 'Not in the engine’s ticket list')}
                </span>
              )}
            </span>
            {places.map((place) => (
              <QuiboAgentPlaceBadge key={place} place={place} />
            ))}
            {waitingCount > 0 ? (
              <QuiboAgentWaitingBadge count={waitingCount > 1 ? waitingCount : undefined} />
            ) : ticket ? (
              <span className="shrink-0 text-xs text-muted-foreground max-sm:hidden">
                {claimWaits(ticket.status)
                  ? t('quibo.shell.agents.waiting', 'Waiting')
                  : getOrcaStatusLabel(ticket.status, t)}
              </span>
            ) : null}
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums max-sm:hidden">
              {agentCount + cloudCount === 0 && workers.length > 0
                ? t('quibo.shell.agents.noTerminalRunning', 'No terminal running')
                : [
                    agentCount > 0 || cloudCount === 0
                      ? t('quibo.shell.agents.agentCount', '{{count}} agents', {
                          count: agentCount,
                          defaultValue_one: '{{count}} agent'
                        })
                      : null,
                    cloudCount > 0
                      ? t('quibo.shell.agents.computerCloud', '{{count}} cloud sessions', {
                          count: cloudCount,
                          defaultValue_one: '{{count}} cloud session'
                        })
                      : null
                  ]
                    .filter(Boolean)
                    .join(' · ')}
            </span>
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="border-t border-border bg-background/40 pl-6">
            {workers.length > 0 ? (
              <WorkerList workers={workers} {...actions} />
            ) : (
              <p className="px-3.5 py-2.5 text-xs text-muted-foreground">
                {t(
                  'quibo.shell.agents.agentNotReported',
                  'The engine is running this ticket but does not say which agent has it.'
                )}
              </p>
            )}
          </div>
        </CollapsibleContent>
      </li>
    </Collapsible>
  )
}

function readProblem(computer: QuiboPipelineComputer): 'loading' | 'unread' | null {
  if (computer.state === 'loading') {
    return 'loading'
  }
  const unread = computer.snapshot?.unread ?? []
  return computer.state === 'offline' || unread.includes('claims') || unread.includes('tickets')
    ? 'unread'
    : null
}

export function QuiboTicketWorkers({
  groups,
  withoutTicket,
  computers,
  hasOrganisation,
  action,
  ...actions
}: {
  groups: readonly QuiboTicketGroup[]
  withoutTicket: readonly QuiboTicketWorker[]
  /** The engines asked about the selected organisation. */
  computers: readonly QuiboPipelineComputer[]
  hasOrganisation: boolean
  action: React.ReactNode
} & QuiboWorkerActions): React.JSX.Element {
  const t = useTranslate()
  const unread = computers.filter((computer) => readProblem(computer) === 'unread')
  const ticketCount = groups.filter(
    ({ workers }) => !workers.length || workers.some(isAtWork)
  ).length
  const sessionCount = withoutTicket.filter(isAtWork).length
  const loading = computers.some((computer) => readProblem(computer) === 'loading')
  return (
    <>
      <QuiboAgentsSection
        testId="quibo-ticket-workers"
        title={t('quibo.shell.agents.onTickets', 'Working on tickets')}
        count={
          ticketCount > 0
            ? t('quibo.shell.agents.ticketCount', '{{count}} tickets', {
                count: ticketCount,
                defaultValue_one: '{{count}} ticket'
              })
            : null
        }
        action={action}
      >
        {unread.length > 0 ? (
          <QuiboAgentsNote warning>
            {t(
              'quibo.shell.agents.ticketsUnread',
              'Could not read the engine’s tickets on {{computers}}. Its agents may be missing here.',
              { computers: unread.map(({ name }) => name).join(', ') }
            )}
          </QuiboAgentsNote>
        ) : null}
        {groups.length > 0 ? (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {groups.map((group) => (
              <TicketRow key={group.key} group={group} {...actions} />
            ))}
          </ul>
        ) : loading ? (
          <QuiboAgentsNote>
            {t('quibo.shell.agents.ticketsLoading', 'Reading tickets…')}
          </QuiboAgentsNote>
        ) : unread.length === 0 ? (
          <QuiboAgentsNote>
            {hasOrganisation
              ? t('quibo.shell.agents.noTicketWorkers', 'No agent is working on a ticket.')
              : t(
                  'quibo.shell.agents.noOrganisation',
                  'No organisation is selected, so there are no tickets to show.'
                )}
          </QuiboAgentsNote>
        ) : null}
      </QuiboAgentsSection>
      {withoutTicket.length > 0 ? (
        <QuiboAgentsSection
          testId="quibo-workers-without-ticket"
          title={t('quibo.shell.agents.withoutTicket', 'Without a ticket')}
          count={
            sessionCount > 0
              ? t('quibo.shell.agents.sessionCount', '{{count}} sessions', {
                  count: sessionCount,
                  defaultValue_one: '{{count}} session'
                })
              : null
          }
        >
          <div className="overflow-hidden rounded-lg border border-border bg-card">
            <WorkerList workers={withoutTicket} {...actions} />
          </div>
        </QuiboAgentsSection>
      ) : null}
    </>
  )
}
