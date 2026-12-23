import type React from 'react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { agentTypeToIconAgent } from '../../../../shared/agent-status/presentation/agent-type-icon-agent'
import { useWorktreeAgentRows } from '../sidebar/workspace-card/activity/useWorktreeAgentRows'
import { getOrcaStatusBadgeVariant, getOrcaStatusLabel } from './orca-status-labels'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { TimeAgo } from './QuiboHealthTables'
import { QuiboPipelineActivity } from './QuiboPipelineActivity'
import { PipelineGap } from './QuiboPipelineCells'
import type { QuiboPipelineRowActions } from './QuiboPipelineRow'
import { QuiboTicketCard, QuiboTicketNote, QuiboTicketSection } from './QuiboTicketSection'
import { formatComputerName } from './QuiboTopBar'
import { standingRoleName, type useQuiboStandingSessions } from './use-quibo-standing-sessions'
import type { QuiboDrawerTicket } from './use-quibo-drawer-ticket'

/** The standing agents that run in the organisation's terminals. */
export type QuiboStandingAgents = ReturnType<typeof useQuiboStandingSessions>

function WorkspaceAgentIcon({ workspaceId }: { workspaceId: string }): React.JSX.Element | null {
  const type = useWorktreeAgentRows(workspaceId)[0]?.agentType
  const agent = type && agentTypeToIconAgent(type)
  return agent ? <AgentIcon agent={agent} monochrome /> : null
}

/** Who works on the ticket now, else who last did. */
export function QuiboTicketAgents({
  detail,
  agents: { standing, openStanding },
  onOpenWorkspace,
  onOpenCloudSession
}: {
  detail: QuiboDrawerTicket
  agents: QuiboStandingAgents
} & QuiboPipelineRowActions): React.JSX.Element {
  const t = useTranslate()
  const { ticket, row, claim, claimsRead, computer } = detail
  const machineOf = (id: string | undefined) =>
    computer?.snapshot?.machines.find((machine) => machine.id === id)
  const placeOf = (id: string | undefined) => (machineOf(id)?.kind === 'cloud' ? 'cloud' : 'local')
  const workspaceId = row?.workspaceId ?? null
  const cloudSession = row?.cloudSession ?? null
  const lastRun = ticket?.lastRun ?? null
  const open = t('quibo.shell.drawer.open', 'Open')
  const assignee = ticket?.assignedTo
  // Its own run is already named by the claim.
  const assigned = assignee && claim?.role?.toLowerCase() !== assignee ? assignee : null
  const session = standing.find(({ role }) => role === assigned)
  const working = (claim || workspaceId ? 1 : 0) + (cloudSession ? 1 : 0)
  const nobody = working === 0
  return (
    <QuiboTicketSection
      id="agents"
      title={t('quibo.shell.nav.agents', 'Agents')}
      count={working + (assigned ? 1 : 0)}
    >
      {assigned ? (
        <QuiboTicketCard>
          <span className="min-w-0 flex-1 truncate font-medium">
            {standingRoleName(t, assigned)}
          </span>
          <Badge variant="compactOutline">{t('quibo.shell.drawer.assigned', 'Assigned')}</Badge>
          {session ? (
            <Button variant="outline" size="xs" onClick={() => openStanding(session)}>
              {open}
            </Button>
          ) : null}
        </QuiboTicketCard>
      ) : null}
      {claim || workspaceId ? (
        <QuiboTicketCard>
          {workspaceId ? <WorkspaceAgentIcon workspaceId={workspaceId} /> : null}
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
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
              {machineOf(claim?.machineId)?.kind || workspaceId ? (
                <QuiboAgentPlaceBadge place={placeOf(claim?.machineId)} />
              ) : null}
            </div>
            {row?.group === 'running' && workspaceId ? (
              <QuiboPipelineActivity
                workspaceId={workspaceId}
                lastActivityAt={row.lastActivityAt}
              />
            ) : null}
            {workspaceId ? null : (
              <p className="mt-0.5 text-2xs text-muted-foreground">
                {t('quibo.shell.drawer.noWorkspace', 'No workspace open here')}
              </p>
            )}
          </div>
          {row?.waiting ? (
            <QuiboAgentWaitingBadge />
          ) : claim ? (
            <Badge variant={getOrcaStatusBadgeVariant(claim.status)}>
              {getOrcaStatusLabel(claim.status, t)}
            </Badge>
          ) : null}
          {workspaceId ? (
            <Button variant="outline" size="xs" onClick={() => onOpenWorkspace(workspaceId)}>
              {open}
            </Button>
          ) : null}
        </QuiboTicketCard>
      ) : null}
      {cloudSession ? (
        <QuiboTicketCard>
          <AgentIcon agent="claude" monochrome />
          <span className="min-w-0 flex-1 truncate font-medium">
            {t('quibo.shell.factory.openCloudSession', 'Cloud session')}
          </span>
          <QuiboAgentPlaceBadge place="cloud" />
          <Button variant="outline" size="xs" onClick={() => onOpenCloudSession(cloudSession)}>
            {open}
          </Button>
        </QuiboTicketCard>
      ) : null}
      {!claimsRead && !claim ? (
        <QuiboTicketNote>
          {t('quibo.shell.drawer.agentsUnread', 'Its engine did not say which agent holds it.')}
        </QuiboTicketNote>
      ) : nobody && lastRun ? (
        <QuiboTicketCard>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {t('quibo.shell.drawer.lastAgent', 'No agent now. The last one started')}{' '}
            <TimeAgo at={lastRun.claimedAt} />
          </span>
          {machineOf(lastRun.machineId)?.kind ? (
            <QuiboAgentPlaceBadge place={placeOf(lastRun.machineId)} />
          ) : null}
        </QuiboTicketCard>
      ) : nobody && !assigned ? (
        <PipelineGap gap={row?.gaps.agent ?? null} />
      ) : null}
    </QuiboTicketSection>
  )
}
