import type React from 'react'
import { useCallback, useEffect, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { toggleWorktreePaletteFromShortcut } from '@/hooks/app-commands/settings-sidebar-ipc-bridge'
import { appStoreActions } from '@/store/actions'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import type { Repo } from '../../../../shared/repository/repo-types'
import { QuiboAgentsView } from './QuiboAgentsView'
import { QuiboAppsView } from './QuiboAppsView'
import { QuiboFactoryView } from './QuiboFactoryView'
import { QuiboAddOrganisationDialogs } from './QuiboAddOrganisationDialogs'
import { QuiboNotificationBell } from './QuiboNotificationBell'
import { QuiboOrgRail } from './QuiboOrgRail'
import { openCloudSession, teleportCloudSession } from './quibo-cloud-session-actions'
import { openCheckedUrl } from './quibo-https-url'
import { reposOnComputer } from './quibo-org-apps'
import { resolveLiveAgentCount } from './quibo-live-agent-count'
import { QuiboSettingsWindow } from './QuiboSettingsWindow'
import { QuiboShellContent } from './QuiboShellContent'
import { QuiboShellSidebar } from './QuiboShellSidebar'
import { QuiboSignOutDialog } from './QuiboSignOutDialog'
import { QuiboStatusBar } from './QuiboStatusBar'
import { QuiboTicketDrawerHost } from './QuiboTicketDrawer'
import { waitingTicketSlugs } from './quibo-waiting-agents'
import { useNotionSprintCounts } from './use-notion-sprint-counts'
import { QUIBO_SHELL_THEME_VARS, type QuiboComputerOption } from './quibo-shell-types'
import { formatComputerName, QuiboTopBar } from './QuiboTopBar'
import { useQuiboAddOrganisation } from './use-quibo-add-organisation'
import { useQuiboAttention } from './use-quibo-attention'
import { useQuiboCloudSessions } from './use-quibo-cloud-sessions'
import { useQuiboComputerSessions } from './use-quibo-computer-sessions'
import { useQuiboHomeSessions } from './use-quibo-home-sessions'
import { useQuiboOpenApp } from './use-quibo-open-app'
import { useQuiboOrgApps } from './use-quibo-org-apps'
import { useQuiboNotices } from './use-quibo-notices'
import { useQuiboOrgBadges } from './use-quibo-org-badges'
import { useQuiboOrgNotion } from './use-quibo-org-notion'
import { useQuiboOrgWork } from './use-quibo-org-work'
import { useQuiboSettingsWindow } from './use-quibo-settings-window'
import { useQuiboShellCommands } from './use-quibo-shell-commands'
import { useQuiboShellState } from './use-quibo-shell-state'
import { useQuiboSignOut } from './use-quibo-sign-out'
import { useQuiboSidebarCollapsed } from './use-quibo-sidebar-collapsed'
import { useQuiboStandingSessions } from './use-quibo-standing-sessions'
import { useQuiboWorkspaceView } from './use-quibo-workspace-view'
import { useQuiboTicketDrawer } from './use-quibo-ticket-drawer'

const NO_WORKTREES = {}
const NO_REPOS: readonly Repo[] = []

type QuiboShellProps = {
  renderTerminalSlot: (isVisible: boolean) => React.ReactNode
  automationsSlot: React.ReactNode
  settingsSlot: React.ReactNode
}

const openSearch = (): void => toggleWorktreePaletteFromShortcut({ openOnly: true })

export function QuiboShell({
  renderTerminalSlot,
  automationsSlot,
  settingsSlot
}: QuiboShellProps): React.JSX.Element {
  const t = useTranslate()
  const state = useQuiboShellState()
  const { setSection } = state
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const { collapsed: sidebarCollapsed, toggle: toggleSidebar } = useQuiboSidebarCollapsed()
  const settingsWindow = useQuiboSettingsWindow(state.target, state.activeOrg !== null)
  const { open: settingsOpen, openSettings, openOrgPage } = settingsWindow
  const addOrganisation = useQuiboAddOrganisation(state, settingsOpen)
  const signOut = useQuiboSignOut(state, addOrganisation.savedSettings, settingsWindow)

  const hostRepos = useMemo(
    () => reposOnComputer(repos ?? NO_REPOS, state.activeComputer),
    [repos, state.activeComputer]
  )

  const waitingSlugs = useMemo(
    () => waitingTicketSlugs(state.snapshot, state.fleet),
    [state.snapshot, state.fleet]
  )
  const {
    sessions,
    tabs: unplacedTabs,
    readings: sessionsReadings,
    retry: retrySessions
  } = useQuiboComputerSessions(state, repos ?? NO_REPOS, waitingSlugs)
  const orgApps = useQuiboOrgApps(
    state,
    repos ?? NO_REPOS,
    hostRepos,
    worktreesByRepo ?? NO_WORKTREES,
    waitingSlugs,
    sessions
  )

  const agentsVisible = !state.orgsError && state.section === 'agents'
  const openBot = botOfHomeWorkspace(useBots(useBotsEnabled()), activeWorktreeId)
  const {
    sessionOpen,
    openSession: handleSelectSession,
    showSession,
    showList
  } = useQuiboWorkspaceView(state, sessions, {
    agentsVisible,
    settingsOpen,
    botChatOpen: openBot !== null
  })
  const sessionVisible = agentsVisible && sessionOpen

  const handleTeleport = useCallback(
    (session: QuiboCloudSession, computer: QuiboComputerOption) =>
      teleportCloudSession(session, computer, handleSelectSession, t),
    [handleSelectSession, t]
  )

  const handleNewSession = useCallback(() => {
    setSection('agents')
    appStoreActions.openModal('add-repo')
  }, [setSection])

  const drawer = useQuiboTicketDrawer({
    computerId: state.activeComputer.id,
    orgName: state.activeOrg?.name ?? null,
    section: state.section,
    setSection
  })
  useQuiboShellCommands(state, drawer.goToSection, settingsWindow)
  const cloudSessions = useQuiboCloudSessions(
    state.computers,
    agentsVisible || state.section === 'factory' || drawer.opened !== null
  )
  const orgNotion = useQuiboOrgNotion(
    state.target,
    state.activeOrg,
    state.snapshot,
    state.lastSyncedAt
  )
  const notionConnected = orgNotion.organisationId
    ? Boolean(orgNotion.status?.connected)
    : Boolean(state.snapshot?.notionConnected)
  const {
    counts: sprintCounts,
    cardTitles,
    tasksCount,
    notionSynced
  } = useNotionSprintCounts(
    state.target,
    orgNotion,
    state.lastSyncedAt,
    state.workItems.tickets,
    state.snapshot
  )

  const { sessionTabs, ownTabs, automations, computerAgents, otherOrgs, ...placed } =
    useQuiboOrgWork(state, repos ?? NO_REPOS, unplacedTabs, cloudSessions, cardTitles)
  const standingAgents = useQuiboStandingSessions(
    state.activeOrg?.name ?? null,
    sessionTabs,
    handleSelectSession
  )
  const openApp = useQuiboOpenApp(state, drawer.list.close)
  const runningSessionsCount = ownTabs.filter((tab) => tab.agent && !tab.waiting).length

  const runningSessionsForHome = useQuiboHomeSessions(
    state,
    ownTabs,
    handleSelectSession,
    standingAgents
  )

  // Why: readiness marker for the CDP smoke; busy until the active org's snapshot has loaded.
  const orgDataBusy =
    !state.orgsError && (state.orgsLoading || (Boolean(state.activeOrg) && !state.snapshot))

  // Trigger a fit/paint pass after a session becomes visible so xterm paints immediately on first open.
  useEffect(() => {
    if (!sessionVisible) {
      return
    }
    let frame2 = 0
    const frame1 = window.requestAnimationFrame(() => {
      frame2 = window.requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'))
      })
    })
    return () => {
      window.cancelAnimationFrame(frame1)
      window.cancelAnimationFrame(frame2)
    }
  }, [sessionVisible, activeWorktreeId])

  const runningAgentsCount = resolveLiveAgentCount(
    state.activeOrg?.runningAgentsCount ?? 0,
    runningSessionsCount
  )
  const waitingAgentsCount = resolveLiveAgentCount(
    state.activeOrg?.waitingAgentsCount ?? 0,
    ownTabs.filter((tab) => tab.waiting).length
  )

  const { attention, factoryRequest, needsYouRequest, openFactory, openItem } = useQuiboAttention(
    state,
    drawer
  )
  useQuiboNotices(state, drawer.list.close)
  const orgBadges = useQuiboOrgBadges(state, attention, otherOrgs)

  return (
    <div
      data-quibo-shell=""
      className="dark flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#0b0b0c] text-[#ececef]"
      style={QUIBO_SHELL_THEME_VARS as React.CSSProperties}
    >
      <QuiboTopBar
        onOpenSearch={openSearch}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={toggleSidebar}
        bell={
          <QuiboNotificationBell
            attention={attention}
            activeOrgName={state.activeOrg?.name ?? null}
            showComputer={Boolean(state.activeComputer.isAllMachines) && state.fleet.length > 1}
            active={state.section === 'needs-you'}
            onOpenItem={openItem}
            onSeeAll={() => setSection('needs-you')}
          />
        }
      />

      <div
        className="relative flex min-h-0 flex-1 overflow-hidden outline-none"
        {...drawer.surface}
      >
        <QuiboOrgRail
          orgs={state.orgs}
          badges={orgBadges}
          loading={state.orgsLoading && !state.orgsError}
          activeOrgName={state.activeOrg?.name ?? null}
          onSelectOrg={state.selectOrg}
          addActions={addOrganisation.actions}
          addButtonRef={addOrganisation.addButtonRef}
          online={state.activeComputer.online}
          onOpenSettings={openSettings}
          settingsActive={settingsOpen}
          onSignOut={signOut.status.kind === 'ready' ? signOut.ask : undefined}
        />

        {!sidebarCollapsed ? (
          <QuiboShellSidebar
            state={state}
            goToSection={drawer.goToSection}
            settings={settingsWindow}
            notionConnected={notionConnected}
            tasksCount={tasksCount}
            runningSessionsCount={runningSessionsCount}
            waitingAgentsCount={waitingAgentsCount}
            agents={standingAgents}
            sessionsReadings={sessionsReadings}
            sessionVisible={sessionVisible}
            view={{ showSession, showList }}
            apps={orgApps}
            openApp={openApp}
          />
        ) : null}

        <main
          data-workspace-shell-content=""
          aria-busy={orgDataBusy || undefined}
          className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#0b0b0c]"
        >
          <QuiboTicketDrawerHost
            drawer={drawer}
            state={state}
            notionOrganisationId={orgNotion.organisationId}
            agents={standingAgents}
            repos={hostRepos}
            worktreesByRepo={worktreesByRepo ?? NO_WORKTREES}
            cloudSessions={cloudSessions}
            onOpenWorkspace={handleSelectSession}
            onOpenCloudSession={openCloudSession}
          >
            <QuiboShellContent
              state={state}
              needsYouRequest={needsYouRequest}
              addActions={addOrganisation.actions}
              notion={orgNotion}
              attention={attention}
              drawer={drawer.list}
              standingAgents={{ standing: standingAgents.standing, readings: sessionsReadings }}
              onOpenIntegrations={() => openOrgPage('integrations')}
              sprintCounts={sprintCounts}
              runningSessions={runningSessionsForHome}
              liveAgentCount={runningAgentsCount}
              waitingAgentCount={waitingAgentsCount}
              automations={automations}
              computerAgents={computerAgents}
              factorySlot={
                <QuiboFactoryView
                  key={factoryRequest.id}
                  initialTab={factoryRequest.tab}
                  initialSearch={factoryRequest.search}
                  state={state}
                  drawer={drawer.list}
                  activeOrg={state.activeOrg}
                  repos={hostRepos}
                  worktreesByRepo={worktreesByRepo ?? NO_WORKTREES}
                  cloudSessions={cloudSessions}
                  onOpenUrl={openCheckedUrl}
                  onOpenWorkspace={handleSelectSession}
                  onOpenCloudSession={openCloudSession}
                />
              }
              appsSlot={
                <QuiboAppsView
                  key={`${state.activeComputer.id}:${state.activeOrg?.name}`}
                  apps={orgApps}
                  openApp={openApp}
                  subtitle={[state.activeOrg?.name, formatComputerName(state.activeComputer.label)]
                    .filter(Boolean)
                    .join(' · ')}
                  orgName={state.activeOrg?.name ?? null}
                  computer={state.activeComputer}
                  tickets={state.workItems.tickets}
                  drawer={drawer.list}
                  onOpenWorkspace={handleSelectSession}
                  onAddRepository={() => appStoreActions.openModal('add-repo')}
                  onNewWorkspace={(initialRepoId) =>
                    appStoreActions.openModal('new-workspace-composer', { initialRepoId })
                  }
                />
              }
              automationsSlot={automationsSlot}
            />
          </QuiboTicketDrawerHost>
          <div
            className={agentsVisible ? 'flex min-h-0 flex-1 overflow-hidden' : 'hidden'}
            aria-hidden={!agentsVisible}
          >
            <QuiboAgentsView
              activeComputer={state.activeComputer}
              activeOrg={state.activeOrg}
              snapshot={state.snapshot}
              fleet={state.fleet}
              sessionTabs={sessionTabs}
              standing={standingAgents.standing}
              onOpenStanding={standingAgents.openStanding}
              sessionsReadings={sessionsReadings}
              onRetrySessions={retrySessions}
              cloudSessions={cloudSessions}
              placedCloudSessions={placed.cloudSessions}
              cardTitles={cardTitles}
              runningAgentsCount={runningAgentsCount}
              waitingAgentsCount={waitingAgentsCount}
              onOpenCloudSession={openCloudSession}
              onTeleport={handleTeleport}
              onSelectComputer={state.selectComputer}
              onSelectOrg={state.selectOrg}
              onSelectSession={handleSelectSession}
              onNewSession={handleNewSession}
              onNavigate={drawer.goToSection}
              visible={agentsVisible}
              sessionOpen={sessionOpen}
              onShowSession={showSession}
              onShowList={showList}
              onOpenBotSettings={() => openSettings('bots')}
              terminalSlot={renderTerminalSlot(sessionVisible && activeWorktreeId !== null)}
            />
          </div>
        </main>
      </div>

      <QuiboStatusBar
        computers={state.computers}
        activeComputer={state.activeComputer}
        fleet={state.fleet}
        orgName={state.activeOrg?.name ?? null}
        agents={computerAgents}
        onSelectComputer={state.selectComputer}
        onOpenRemoteHosts={() => openSettings('servers')}
        health={state.health}
        notionConnected={
          orgNotion.organisationId ? Boolean(orgNotion.status?.connected) : undefined
        }
        notionSynced={notionSynced}
        healthChecking={state.healthChecking}
        claudeLimits={state.claudeLimits}
        claudeComputerName={state.targetComputerName}
        runningAgentsCount={
          runningAgentsCount === 0 && state.activeOrg?.online === false ? null : runningAgentsCount
        }
        waitingAgentsCount={waitingAgentsCount}
        onNavigate={drawer.goToSection}
        onOpenAccounts={() => openSettings('accounts')}
        onRefresh={() => void state.refreshAll()}
      />
      <QuiboAddOrganisationDialogs
        add={addOrganisation}
        state={state}
        notion={orgNotion}
        hostRepos={hostRepos}
        settings={settingsWindow}
      />
      <QuiboSettingsWindow
        window={settingsWindow}
        state={state}
        notion={orgNotion}
        settingsSlot={settingsSlot}
        apps={orgApps}
        signOut={signOut}
        onOpenAppSecrets={openApp.openSecrets}
        onOpenCosts={() => openFactory('costs')}
      />
      <QuiboSignOutDialog signOut={signOut} />
    </div>
  )
}
