import type React from 'react'
import { useCallback, useEffect, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { toggleWorktreePaletteFromShortcut } from '@/hooks/app-commands/settings-sidebar-ipc-bridge'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { QuiboCloudSession } from '../../../../shared/quibo/cloud-session'
import { claimWaits } from '../../../../shared/quibo/waiting-agents'
import { QuiboAgentsView, type QuiboSessionTab } from './QuiboAgentsView'
import { QuiboAppsView, type QuiboApp } from './QuiboAppsView'
import { QuiboFactoryView } from './QuiboFactoryView'
import { QuiboAddOrganisationDialogs } from './QuiboAddOrganisationDialogs'
import { QuiboNotificationBell } from './QuiboNotificationBell'
import { QuiboOrgRail } from './QuiboOrgRail'
import { openCloudSession, teleportCloudSession } from './quibo-cloud-session-actions'
import { openCheckedUrl } from './quibo-https-url'
import { resolveLiveAgentCount } from './quibo-live-agent-count'
import { sectionToTopLevelView } from './quibo-section-view'
import { sessionTicketSlug } from './quibo-session-ticket'
import { QuiboShellContent } from './QuiboShellContent'
import { QuiboSidebar } from './QuiboSidebar'
import { QuiboStatusBar } from './QuiboStatusBar'
import { waitingTicketSlugs } from './quibo-waiting-agents'
import { useNotionSprintCounts } from './use-notion-sprint-counts'
import { QUIBO_SHELL_THEME_VARS, type QuiboComputerOption } from './quibo-shell-types'
import { formatComputerName, QuiboTopBar } from './QuiboTopBar'
import { useQuiboAddOrganisation } from './use-quibo-add-organisation'
import { useQuiboAttention } from './use-quibo-attention'
import { useQuiboCloudSessions } from './use-quibo-cloud-sessions'
import { useQuiboOrgNotion } from './use-quibo-org-notion'
import { useQuiboSettingsNavigation } from './use-quibo-settings-navigation'
import { useQuiboSettingsReturn } from './use-quibo-settings-return'
import { useQuiboShellState } from './use-quibo-shell-state'
import { useQuiboSidebarCollapsed } from './use-quibo-sidebar-collapsed'

// The home-folder pseudo-project ("Home", "Home 16", "Home-abc123") is not an org repo.
function isHomeFolderRepo(name: string): boolean {
  return /^home([\s-]+[\w-]+)?$/i.test(name.trim())
}

const NO_WORKTREES = {}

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
  const addOrganisation = useQuiboAddOrganisation(state.activeComputer)
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeView = useAppStoreKey('activeView')
  const { collapsed: sidebarCollapsed, toggle: toggleSidebar } = useQuiboSidebarCollapsed()
  useQuiboSettingsReturn(state.section, activeView, setSection)
  const openSettings = useQuiboSettingsNavigation(state.section, state.target, setSection)
  const selectOrg = (name: string): void => {
    state.selectOrg(name)
    if (state.section === 'settings') {
      setSection('home')
    }
  }

  // Build projects & session tabs from the selected computer's repos/worktrees + engine snapshot.
  const hostRepos = useMemo(() => {
    const all = repos ?? []
    if (state.activeComputer.isAllMachines) {
      return all
    }
    if (state.activeComputer.isLocal) {
      return all.filter((r) => !r.connectionId)
    }
    return all.filter(
      (r) =>
        r.connectionId === state.activeComputer.id ||
        (r as { ownerHostId?: string }).ownerHostId === state.activeComputer.id ||
        (r as { environmentId?: string }).environmentId === state.activeComputer.id
    )
  }, [repos, state.activeComputer])

  const waitingSlugs = useMemo(
    () => waitingTicketSlugs(state.snapshot, state.fleet),
    [state.snapshot, state.fleet]
  )
  const sessionTabs = useMemo<QuiboSessionTab[]>(() => {
    const tabs: QuiboSessionTab[] = []
    for (const repo of hostRepos) {
      const worktrees = (worktreesByRepo?.[repo.id] ?? []).filter((w) => !w.isArchived)
      for (const wt of worktrees) {
        const ticketSlug = sessionTicketSlug(wt)
        tabs.push({
          id: wt.id,
          label: wt.displayName || repo.displayName,
          subtitle: isHomeFolderRepo(repo.displayName)
            ? t('quibo.shell.nav.home', 'Home')
            : repo.displayName,
          active: wt.id === activeWorktreeId,
          live: true,
          waiting: ticketSlug !== null && waitingSlugs.has(ticketSlug),
          ticketSlug
        })
      }
    }
    return tabs
  }, [hostRepos, worktreesByRepo, activeWorktreeId, waitingSlugs, t])
  const waitingSessionsCount = sessionTabs.filter((tab) => tab.waiting).length
  const runningSessionsCount = sessionTabs.length - waitingSessionsCount

  const projects = useMemo<QuiboApp[]>(() => {
    const byName = new Map<string, QuiboApp>()
    for (const repo of hostRepos) {
      if (isHomeFolderRepo(repo.displayName)) {
        continue
      }
      const open = (worktreesByRepo?.[repo.id] ?? []).filter((w) => !w.isArchived)
      const waitingSessions = open.filter((w) =>
        waitingSlugs.has(sessionTicketSlug(w) ?? '')
      ).length
      byName.set(repo.displayName, {
        id: repo.id,
        name: repo.displayName,
        branch: 'main',
        liveSessions: open.length - waitingSessions,
        waitingSessions
      })
    }
    for (const engineProj of state.snapshot?.projects ?? []) {
      if (!byName.has(engineProj.name)) {
        byName.set(engineProj.name, engineProj)
      }
    }
    return [...byName.values()]
  }, [hostRepos, worktreesByRepo, state.snapshot?.projects, waitingSlugs])

  const handleSelectSession = useCallback(
    (worktreeId: string) => {
      appStoreActions.setActiveWorktree(worktreeId)
      setSection('agents')
    },
    [setSection]
  )

  const handleTeleport = useCallback(
    (session: QuiboCloudSession, computer: QuiboComputerOption) =>
      teleportCloudSession(session, computer, handleSelectSession, t),
    [handleSelectSession, t]
  )

  const handleSelectProject = useCallback(
    (projectId: string) => {
      const wt = (worktreesByRepo?.[projectId] ?? []).find((w) => !w.isArchived)
      if (wt) {
        appStoreActions.setActiveWorktree(wt.id)
      }
      setSection('agents')
    },
    [worktreesByRepo, setSection]
  )

  const handleNewSession = useCallback(() => {
    setSection('agents')
    appStoreActions.openModal('add-repo')
  }, [setSection])

  // Why: keep the full list for the active count; the home card only previews the first few.
  const runningSessionsForHome = useMemo(() => {
    const claimItems = (state.snapshot?.claims ?? []).map((claim) => {
      const waiting = claimWaits(claim.status)
      return {
        id: `claim:${claim.ticketId}`,
        title: `${claim.cardId} · ${claim.ticketTitle}`,
        subtitle: `${claim.role || t('quibo.shell.session.agent', 'Agent')} · ${claim.machineName}`,
        detail: t('quibo.shell.session.status', 'Status: {{status}}', {
          status: waiting ? t('quibo.shell.agents.waiting', 'Waiting') : claim.status
        }),
        waiting,
        onOpen: () => setSection('agents')
      }
    })
    const waitingItems = claimItems.filter((item) => item.waiting)
    if (claimItems.length > waitingItems.length) {
      return [...claimItems.filter((item) => !item.waiting), ...waitingItems]
    }
    const sessionItems = sessionTabs
      .filter((tab) => !tab.waiting || waitingItems.length === 0)
      .map((tab) => ({
        id: tab.id,
        title: tab.label,
        subtitle: `${tab.subtitle} · ${state.activeComputer.label}`,
        detail: t('quibo.shell.session.activeTerminal', 'Active terminal session'),
        waiting: tab.waiting,
        onOpen: () => handleSelectSession(tab.id)
      }))
    return [...waitingItems, ...sessionItems]
  }, [
    state.snapshot?.claims,
    sessionTabs,
    state.activeComputer.label,
    setSection,
    handleSelectSession,
    t
  ])

  const agentsVisible = !state.orgsError && state.section === 'agents'
  const cloudSessions = useQuiboCloudSessions(
    state.computers,
    agentsVisible || state.section === 'factory'
  )
  // Why: readiness marker for the CDP smoke; busy until the active org's snapshot has loaded.
  const orgDataBusy =
    !state.orgsError && (state.orgsLoading || (Boolean(state.activeOrg) && !state.snapshot))

  // Keep the underlying workspace view in sync so Terminal sees clean hidden -> visible transitions.
  useEffect(() => {
    appStoreActions.setActiveView(agentsVisible ? 'terminal' : sectionToTopLevelView(state.section))
    if (!agentsVisible) {
      return
    }
    const first = sessionTabs[0]
    if (first && !sessionTabs.some((t) => t.id === activeWorktreeId)) {
      appStoreActions.setActiveWorktree(first.id)
    }
  }, [agentsVisible, state.section, sessionTabs, activeWorktreeId])

  // Trigger a fit/paint pass after Agents becomes visible so xterm paints immediately on first open.
  useEffect(() => {
    if (!agentsVisible) {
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
  }, [agentsVisible, activeWorktreeId])

  const runningAgentsCount = resolveLiveAgentCount(
    state.activeOrg?.runningAgentsCount ?? 0,
    runningSessionsCount
  )
  const waitingAgentsCount = resolveLiveAgentCount(
    state.activeOrg?.waitingAgentsCount ?? 0,
    waitingSessionsCount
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
  const sprintCounts = useNotionSprintCounts(state.target, orgNotion, state.lastSyncedAt)

  const { attention, factoryRequest, needsYouRequest, openFactory, openItem } = useQuiboAttention(
    state,
    sessionTabs,
    handleSelectSession
  )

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

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <QuiboOrgRail
          orgs={state.orgs}
          loading={state.orgsLoading && !state.orgsError}
          activeOrgName={state.activeOrg?.name ?? null}
          onSelectOrg={selectOrg}
          addActions={addOrganisation.actions}
          addButtonRef={addOrganisation.addButtonRef}
          online={state.activeComputer.online}
          onOpenSettings={openSettings}
          settingsActive={state.section === 'settings'}
        />

        {!sidebarCollapsed && state.section !== 'settings' ? (
          <QuiboSidebar
            activeOrg={state.activeOrg}
            header={{
              orgs: state.orgs,
              notionConnected,
              appCount: projects.length,
              orgSettingsAvailable: Boolean(addOrganisation.actions.connectOrganisation),
              onSelectOrg: selectOrg,
              onOpenSettings: openSettings,
              onOpenApps: () => setSection('apps'),
              onOpenBudgets: () => openFactory('costs')
            }}
            section={state.section}
            onSelectSection={state.setSection}
            onOpenAccounts={() => openSettings('accounts')}
            health={state.health}
            healthChecking={state.healthChecking}
            lastSyncedAt={state.lastSyncedAt}
            runningSessionsCount={runningSessionsCount}
            waitingAgentsCount={waitingAgentsCount}
            openTasksCount={state.activeOrg?.openTasksCount ?? 0}
          />
        ) : null}

        <main
          data-workspace-shell-content=""
          aria-busy={orgDataBusy || undefined}
          className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#0b0b0c]"
        >
          <QuiboShellContent
            state={state}
            needsYouRequest={needsYouRequest}
            addActions={addOrganisation.actions}
            notion={orgNotion}
            sprintCounts={sprintCounts}
            runningSessions={runningSessionsForHome}
            liveAgentCount={runningAgentsCount}
            waitingAgentCount={waitingAgentsCount}
            factorySlot={
              <QuiboFactoryView
                key={factoryRequest.id}
                initialTab={factoryRequest.tab}
                initialSearch={factoryRequest.search}
                state={state}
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
                apps={projects}
                subtitle={[state.activeOrg?.name, formatComputerName(state.activeComputer.label)]
                  .filter(Boolean)
                  .join(' · ')}
                onOpenApp={handleSelectProject}
              />
            }
            automationsSlot={automationsSlot}
            settingsSlot={settingsSlot}
          />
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
              cloudSessions={cloudSessions}
              onOpenCloudSession={openCloudSession}
              onTeleport={handleTeleport}
              onSelectComputer={state.selectComputer}
              onSelectOrg={state.selectOrg}
              onSelectSession={handleSelectSession}
              onNewSession={handleNewSession}
              onNavigate={state.setSection}
              terminalSlot={renderTerminalSlot(agentsVisible && sessionTabs.length > 0)}
            />
          </div>
        </main>
      </div>

      <QuiboStatusBar
        computers={state.computers}
        activeComputer={state.activeComputer}
        fleet={state.fleet}
        onSelectComputer={state.selectComputer}
        onOpenRemoteHosts={() => openSettings('servers')}
        health={state.health}
        notionConnected={
          orgNotion.organisationId ? Boolean(orgNotion.status?.connected) : undefined
        }
        healthChecking={state.healthChecking}
        claudeLimits={state.claudeLimits}
        runningAgentsCount={runningAgentsCount}
        waitingAgentsCount={waitingAgentsCount}
        onNavigate={state.setSection}
        onOpenAccounts={() => openSettings('accounts')}
        onRefresh={() => void state.refreshAll()}
      />
      <QuiboAddOrganisationDialogs add={addOrganisation} />
    </div>
  )
}
