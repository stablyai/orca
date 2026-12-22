import type React from 'react'
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { QuiboControlRoomHome } from './QuiboControlRoomHome'
import { QuiboNeedsYouView, type QuiboNeedsYouRequest } from './QuiboNeedsYouView'
import { QuiboNoOrgWelcome } from './QuiboNoOrgWelcome'
import { QuiboWelcomeNotionStep } from './QuiboNotionSetup'
import { QuiboTasksView } from './QuiboTasksView'
import { busyTaskId, launchTaskById } from './quibo-work-items'
import type { useQuiboOrgNotion } from './use-quibo-org-notion'
import type { QuiboSectionId } from './quibo-shell-types'
import type { QuiboAddActions } from './use-quibo-add-organisation'
import type { QuiboShellState } from './use-quibo-shell-state'

type HomeProps = React.ComponentProps<typeof QuiboControlRoomHome>

type QuiboShellContentProps = {
  state: QuiboShellState
  needsYouRequest: QuiboNeedsYouRequest | null
  addActions: QuiboAddActions
  notion: ReturnType<typeof useQuiboOrgNotion>
  sprintCounts: HomeProps['sprintCounts']
  runningSessions: HomeProps['runningSessions']
  liveAgentCount: HomeProps['liveAgentCount']
  waitingAgentCount: HomeProps['waitingAgentCount']
  factorySlot: React.JSX.Element
  appsSlot: React.JSX.Element
  automationsSlot: React.ReactNode
  settingsSlot: React.ReactNode
}

// Agents, Apps, Automations and Settings work without an organisation, so they stay reachable.
const ORGANISATION_SECTIONS: ReadonlySet<QuiboSectionId> = new Set([
  'home',
  'needs-you',
  'tasks',
  'factory'
])

// The workspace browser is hidden while Tasks is open, so a link opened there would not be seen.
const openExternal = (url: string): void => {
  openAppHttpLink(url, { destination: 'system' })
}

/** The active section's view. Agents renders nothing here: QuiboShell keeps its terminal mounted. */
export function QuiboShellContent({
  state,
  needsYouRequest,
  addActions,
  notion,
  sprintCounts,
  runningSessions,
  liveAgentCount,
  waitingAgentCount,
  factorySlot,
  appsSlot,
  automationsSlot,
  settingsSlot
}: QuiboShellContentProps): React.JSX.Element | null {
  const t = useTranslate()
  const showsWelcome = state.noOrganisation && ORGANISATION_SECTIONS.has(state.section)
  // The welcome screen ends with Notion, for an organisation connected from it.
  const [welcome, setWelcome] = useState<'none' | 'shown' | 'notion'>('none')
  if (showsWelcome && welcome !== 'shown') {
    setWelcome('shown')
  } else if (welcome === 'shown' && !showsWelcome && state.activeOrg && !notion.checking) {
    setWelcome(notion.needsConnection ? 'notion' : 'none')
  }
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
  ) : welcome === 'notion' &&
    state.section === 'home' &&
    state.activeOrg &&
    notion.organisationId &&
    notion.status ? (
    <QuiboWelcomeNotionStep
      key={notion.organisationId}
      target={state.target}
      organisationId={notion.organisationId}
      organisationName={state.activeOrg.name}
      status={notion.status}
      onClose={() => setWelcome('none')}
    />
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
      automations={state.automations}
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
      showComputer={Boolean(state.activeComputer.isAllMachines) && state.fleet.length > 1}
      busyActionId={state.busyActionId}
      actionNotice={state.actionNotice}
      onDecide={(item, decision, note) => void state.decideApproval(item, decision, note)}
      onLaunchTicket={(ticket) => void state.launchTicket(ticket)}
      onRefresh={() => void state.refreshAll()}
    />
  ) : state.section === 'tasks' ? (
    // Remounted per organisation, so no selection, search or late answer carries over.
    <QuiboTasksView
      key={`${state.activeComputer.id}:${state.activeOrg?.name}`}
      notion={notion}
      target={state.target}
      activeOrg={state.activeOrg}
      snapshot={state.snapshot}
      workItems={state.workItems}
      busyActionId={busyTaskId(state.workItems, state.busyActionId)}
      actionNotice={state.actionNotice}
      onLaunchTicket={(id) => launchTaskById(state.workItems, id, state.launchTicket)}
      onOpenExternal={openExternal}
      onRefreshEngine={() => void state.refreshAll()}
    />
  ) : state.section === 'agents' ? null : state.section === 'factory' ? (
    factorySlot
  ) : state.section === 'apps' ? (
    appsSlot
  ) : state.section === 'automations' ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{automationsSlot}</div>
  ) : (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{settingsSlot}</div>
  )
}
