import type React from 'react'
import { useMemo, useState } from 'react'
import { QuiboInviteDialog } from './QuiboInviteDialog'
import { QuiboSidebar } from './QuiboSidebar'
import { QuiboSidebarAgents } from './QuiboSidebarAgents'
import { QuiboSidebarApps } from './QuiboSidebarApps'
import type { QuiboSessionsReading } from './quibo-computer-sessions'
import { appsNavCount, pipelineNavCount, type QuiboNavCount } from './quibo-nav-counts'
import { inviteComputer } from './quibo-org-access'
import type { QuiboOrgApps } from './quibo-org-apps'
import { quiboOrgHosts } from './quibo-org-hosts'
import { pipelineComputers } from './quibo-pipeline-computers'
import type { QuiboOpenApp } from './use-quibo-open-app'
import type { QuiboSectionId } from './quibo-shell-types'
import type { QuiboSettingsWindowState } from './use-quibo-settings-window'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { useQuiboStandingSessions } from './use-quibo-standing-sessions'
import type { QuiboWorkspaceView } from './use-quibo-workspace-view'

/** The sidebar of the selected organisation, with its counts and lists. */
export function QuiboShellSidebar({
  state,
  goToSection,
  settings: { openSettings, openOrgPage },
  notionConnected,
  tasksCount,
  runningSessionsCount,
  waitingAgentsCount,
  agents: { standing, openStanding },
  sessionsReadings,
  sessionVisible,
  showSession,
  apps,
  openApp
}: {
  state: QuiboShellState
  goToSection: (section: QuiboSectionId) => void
  settings: Pick<QuiboSettingsWindowState, 'openSettings' | 'openOrgPage'>
  notionConnected: boolean
  tasksCount: QuiboNavCount | undefined
  runningSessionsCount: number
  waitingAgentsCount: number
  agents: ReturnType<typeof useQuiboStandingSessions>
  sessionsReadings: readonly QuiboSessionsReading[]
  sessionVisible: boolean
  showSession: QuiboWorkspaceView['showSession']
  apps: QuiboOrgApps
  openApp: QuiboOpenApp
}): React.JSX.Element {
  const { activeComputer, activeOrg, snapshot, fleet, workItems } = state
  const [invitesTo, setInvitesTo] = useState<string | null>(null)
  const { hosts, inviter, actorRole } = useMemo(() => {
    if (!activeOrg) {
      return { hosts: null, inviter: null, actorRole: null }
    }
    const input = { activeComputer, activeOrg, snapshot, fleet }
    const computers = pipelineComputers(input)
    const inviter = inviteComputer(computers)
    const known = inviter ?? computers.find((computer) => computer.snapshot?.actorRole)
    return {
      hosts: quiboOrgHosts(input),
      inviter,
      actorRole: known?.snapshot?.actorRole ?? null
    }
  }, [activeComputer, activeOrg, snapshot, fleet])
  const pipelineCount = useMemo(
    () =>
      activeOrg
        ? pipelineNavCount({ activeComputer, snapshot, fleet, workItems }, activeOrg)
        : undefined,
    [activeComputer, activeOrg, snapshot, fleet, workItems]
  )
  return (
    <>
      <QuiboSidebar
        activeOrg={activeOrg}
        header={{
          orgs: state.orgs,
          actorRole,
          hosts,
          notionConnected,
          appCount: apps.apps.length,
          onSelectOrg: state.selectOrg,
          onOpenSettings: openSettings,
          onOpenOrgPage: openOrgPage,
          onOpenApps: () => goToSection('apps'),
          onInvite: inviter && activeOrg ? () => setInvitesTo(activeOrg.name) : undefined
        }}
        section={state.section}
        onSelectSection={goToSection}
        onOpenAccounts={() => {
          // Accounts is a sidebar section too: it goes to the current section's root first,
          // so no ticket detail stays open under Settings or after it closes.
          goToSection(state.section)
          openSettings('accounts')
        }}
        health={state.health}
        healthChecking={state.healthChecking}
        lastSyncedAt={state.lastSyncedAt}
        runningSessionsCount={runningSessionsCount}
        waitingAgentsCount={waitingAgentsCount}
        counts={{
          tasks: activeOrg ? tasksCount : undefined,
          factory: pipelineCount,
          apps: appsNavCount(apps)
        }}
        top={
          <QuiboSidebarAgents
            standing={standing}
            sessionsReadings={sessionsReadings}
            sessionVisible={sessionVisible}
            onOpenStanding={openStanding}
            onBotOpened={() => {
              goToSection('agents')
              showSession()
            }}
            onOpenAgents={() => goToSection('agents')}
          />
        }
      >
        {activeOrg ? (
          <QuiboSidebarApps
            apps={apps}
            openAppId={openApp.id}
            onOpenApp={openApp.open}
            onOpenApps={() => goToSection('apps')}
          />
        ) : null}
      </QuiboSidebar>
      {invitesTo && inviter && invitesTo === activeOrg?.name ? (
        <QuiboInviteDialog
          target={inviter.computer.target}
          orgName={invitesTo}
          isOwner={inviter.snapshot?.actorRole === 'owner'}
          onClose={() => setInvitesTo(null)}
        />
      ) : null}
    </>
  )
}
