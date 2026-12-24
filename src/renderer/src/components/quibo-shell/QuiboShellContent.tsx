import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { QuiboControlRoomHome } from './QuiboControlRoomHome'
import { QuiboNeedsYouView, type QuiboNeedsYouRequest } from './QuiboNeedsYouView'
import { QuiboNoOrgWelcome } from './QuiboNoOrgWelcome'
import { QuiboTasksView } from './QuiboTasksView'
import { QuiboWorkflowsView } from './QuiboWorkflowsView'
import type { QuiboAttention } from './quibo-attention-items'
import type { QuiboStandingAgentsReading } from './quibo-internal-ticket-choice'
import type { useQuiboOrgNotion } from './use-quibo-org-notion'
import type { QuiboSectionId } from './quibo-shell-types'
import type { QuiboAddActions } from './use-quibo-add-organisation'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { QuiboTicketDrawer } from './use-quibo-ticket-drawer'

type HomeProps = React.ComponentProps<typeof QuiboControlRoomHome>

type QuiboShellContentProps = {
  state: QuiboShellState
  needsYouRequest: QuiboNeedsYouRequest | null
  addActions: QuiboAddActions
  notion: ReturnType<typeof useQuiboOrgNotion>
  attention: QuiboAttention
  drawer: QuiboTicketDrawer
  standingAgents: QuiboStandingAgentsReading
  onOpenIntegrations: () => void
  sprintCounts: HomeProps['sprintCounts']
  runningSessions: HomeProps['runningSessions']
  liveAgentCount: HomeProps['liveAgentCount']
  waitingAgentCount: HomeProps['waitingAgentCount']
  automations: HomeProps['automations']
  computerAgents: HomeProps['computerAgents']
  factorySlot: React.JSX.Element
  appsSlot: React.JSX.Element
  automationsSlot: React.ReactNode
}

// Agents, Apps and Automations work without an organisation, so they stay reachable.
const ORGANISATION_SECTIONS: ReadonlySet<QuiboSectionId> = new Set([
  'home',
  'needs-you',
  'tasks',
  'factory',
  'workflows'
])

/** The active section's view. Agents renders nothing here: QuiboShell keeps its terminal mounted. */
export function QuiboShellContent({
  state,
  needsYouRequest,
  addActions,
  notion,
  attention,
  drawer,
  standingAgents,
  onOpenIntegrations,
  sprintCounts,
  runningSessions,
  liveAgentCount,
  waitingAgentCount,
  automations,
  computerAgents,
  factorySlot,
  appsSlot,
  automationsSlot
}: QuiboShellContentProps): React.JSX.Element | null {
  const t = useTranslate()
  const severalComputers = Boolean(state.activeComputer.isAllMachines) && state.fleet.length > 1
  const showsWelcome = state.noOrganisation && ORGANISATION_SECTIONS.has(state.section)
  return state.orgsError ? (
    <div
      data-quibo-orgs-error=""
      className="m-6 rounded-[10px] border border-[#232327] bg-[#131316] p-6"
    >
      <div className="text-[14px] font-semibold text-[#ececef]">
        {t('quibo.shell.couldNotReach', 'Could not reach {{computer}}', {
          computer: state.activeComputer.label
        })}
      </div>
      <p className="mt-1.5 text-[12.5px] text-[#a1a1aa]">{state.orgsError}</p>
      <button
        type="button"
        onClick={() => void state.refreshAll()}
        className="mt-4 rounded-md bg-[#ececef] px-3 py-1.5 text-[12px] font-semibold text-[#0b0b0c]"
      >
        {t('quibo.shell.retry', 'Retry')}
      </button>
    </div>
  ) : showsWelcome ? (
    <QuiboNoOrgWelcome computer={state.activeComputer} actions={addActions} />
  ) : state.section === 'home' ? (
    <QuiboControlRoomHome
      activeComputer={state.activeComputer}
      activeOrg={state.activeOrg}
      snapshot={state.snapshot}
      workItems={state.workItems}
      sprintCounts={sprintCounts}
      health={state.health}
      healthChecking={state.healthChecking}
      fleet={state.fleet}
      onSelectComputer={state.selectComputer}
      automations={automations}
      computerAgents={computerAgents}
      claudeLimits={state.claudeLimits}
      runningSessions={runningSessions}
      liveAgentCount={liveAgentCount}
      waitingAgentCount={waitingAgentCount}
      busyActionId={state.busyActionId}
      actionNotice={state.actionNotice}
      onNavigate={state.setSection}
      onApprove={(item) => void state.decideApproval(item, 'approved')}
      onRefresh={() => void state.refreshAll()}
    />
  ) : state.section === 'needs-you' ? (
    <QuiboNeedsYouView
      request={needsYouRequest}
      activeOrg={state.activeOrg}
      snapshot={state.snapshot}
      workItems={state.workItems}
      showComputer={severalComputers}
      busyActionId={state.busyActionId}
      actionNotice={state.actionNotice}
      onDecide={(item, decision, note) => void state.decideApproval(item, decision, note)}
      onLaunchTicket={(ticket) => void state.launchTicket(ticket)}
      onAnswerTicket={state.answerTicket}
      onRefresh={() => void state.refreshAll()}
    />
  ) : state.section === 'tasks' ? (
    // Remounted per organisation, so no selection, search or late answer carries over.
    <QuiboTasksView
      key={`${state.activeComputer.id}:${state.activeOrg?.name}`}
      notion={notion}
      target={state.target}
      targetName={severalComputers ? state.targetComputerName : undefined}
      activeOrg={state.activeOrg}
      snapshot={state.snapshot}
      workItems={state.workItems}
      attention={attention.items}
      drawer={drawer}
      standingAgents={standingAgents}
      actions={state}
      onRefreshEngine={state.refreshAll}
      onOpenIntegrations={onOpenIntegrations}
    />
  ) : state.section === 'agents' ? null : state.section === 'factory' ? (
    factorySlot
  ) : state.section === 'workflows' ? (
    <QuiboWorkflowsView state={state} />
  ) : state.section === 'apps' ? (
    appsSlot
  ) : (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{automationsSlot}</div>
  )
}
