import type React from 'react'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { QuiboProjectSummary } from '../../../../shared/quibo/control-room-types'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import { QuiboAgentsView, type QuiboSessionTab } from './QuiboAgentsView'
import { QuiboControlRoomHome } from './QuiboControlRoomHome'
import { QuiboNeedsYouView } from './QuiboNeedsYouView'
import { QuiboOrgRail } from './QuiboOrgRail'
import { QuiboSidebar } from './QuiboSidebar'
import { QuiboStatusBar } from './QuiboStatusBar'
import { useNotionTaskList } from '../task-page/notion/use-notion-tasks'
import type { QuiboSectionId, QuiboSprintCounts } from './quibo-shell-types'
import { QuiboTasksView } from './QuiboTasksView'
import { QuiboTopBar } from './QuiboTopBar'
import { useQuiboShellState } from './use-quibo-shell-state'

// The home-folder pseudo-project ("Home", "Home 16", "Home-abc123") is not an org repo.
function isHomeFolderRepo(name: string): boolean {
  return /^home([\s-]+[\w-]+)?$/i.test(name.trim())
}

function sectionToTopLevelView(section: QuiboSectionId): TopLevelView {
  if (section === 'agents') {
    return 'terminal'
  }
  if (section === 'tasks') {
    return 'tasks'
  }
  if (section === 'automations') {
    return 'automations'
  }
  if (section === 'settings') {
    return 'settings'
  }
  return 'activity'
}

type QuiboShellProps = {
  renderTerminalSlot: (isVisible: boolean) => React.ReactNode
  automationsSlot: React.ReactNode
  settingsSlot: React.ReactNode
}

export function QuiboShell({
  renderTerminalSlot,
  automationsSlot,
  settingsSlot
}: QuiboShellProps): React.JSX.Element {
  const state = useQuiboShellState()
  const { setSection } = state
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')

  // Build projects & session tabs from the selected computer's repos/worktrees + engine snapshot.
  const hostRepos = useMemo(() => {
    const all = repos ?? []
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

  const sessionTabs = useMemo<QuiboSessionTab[]>(() => {
    const tabs: QuiboSessionTab[] = []
    for (const repo of hostRepos) {
      const worktrees = (worktreesByRepo?.[repo.id] ?? []).filter((w) => !w.isArchived)
      for (const wt of worktrees) {
        tabs.push({
          id: wt.id,
          label: wt.displayName || repo.displayName,
          subtitle: isHomeFolderRepo(repo.displayName) ? 'Home' : repo.displayName,
          active: wt.id === activeWorktreeId,
          live: true
        })
      }
    }
    return tabs.slice(0, 8)
  }, [hostRepos, worktreesByRepo, activeWorktreeId])

  const projects = useMemo<QuiboProjectSummary[]>(() => {
    const byName = new Map<string, QuiboProjectSummary>()
    for (const repo of hostRepos) {
      if (isHomeFolderRepo(repo.displayName)) {
        continue
      }
      const liveCount = (worktreesByRepo?.[repo.id] ?? []).filter((w) => !w.isArchived).length
      byName.set(repo.displayName, {
        id: repo.id,
        name: repo.displayName,
        branch: 'main',
        liveSessions: liveCount
      })
    }
    for (const engineProj of state.snapshot?.projects ?? []) {
      if (!byName.has(engineProj.name)) {
        byName.set(engineProj.name, engineProj)
      }
    }
    return [...byName.values()]
  }, [hostRepos, worktreesByRepo, state.snapshot?.projects])

  const handleOpenExternal = useCallback((url: string) => {
    if (!url) {
      return
    }
    if (window.api?.shell?.openUrl) {
      void window.api.shell.openUrl(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }, [])

  const handleSelectSession = useCallback(
    (worktreeId: string) => {
      appStoreActions.setActiveWorktree(worktreeId)
      setSection('agents')
    },
    [setSection]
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

  const handleOpenSearch = useCallback(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))
  }, [])

  const runningSessionsForHome = useMemo(() => {
    const claimItems = (state.snapshot?.claims ?? []).map((claim) => ({
      id: `claim:${claim.ticketId}`,
      title: `${claim.cardId} · ${claim.ticketTitle}`,
      subtitle: `${claim.role || 'Agent'} · ${claim.machineName}`,
      detail: `Status: ${claim.status}`,
      onOpen: () => setSection('agents')
    }))
    if (claimItems.length > 0) {
      return claimItems
    }
    return sessionTabs.slice(0, 3).map((tab) => ({
      id: tab.id,
      title: tab.label,
      subtitle: `${tab.subtitle} · ${state.activeComputer.label}`,
      detail: 'Active terminal session',
      onOpen: () => handleSelectSession(tab.id)
    }))
  }, [
    state.snapshot?.claims,
    sessionTabs,
    state.activeComputer.label,
    setSection,
    handleSelectSession
  ])

  const agentsVisible = !state.orgsError && state.section === 'agents'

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

  const runningAgentsCount = Math.max(state.activeOrg?.runningAgentsCount ?? 0, sessionTabs.length)

  const isLearningHeroes = Boolean(state.activeOrg?.name.toLowerCase().includes('learning heroes'))
  const homeNotion = useNotionTaskList(state.target, null, '')
  const { loadMore: loadMoreHomeNotion } = homeNotion
  const reloadHomeNotionRef = useRef(homeNotion.reload)
  reloadHomeNotionRef.current = homeNotion.reload
  const notionConnected = Boolean(state.health?.notionConnected)
  const homeNotionEmpty = homeNotion.tasks.length === 0 && !homeNotion.loading
  // Re-fetch Sprint counts once Notion connects, and on every shell sync while still empty.
  useEffect(() => {
    if (notionConnected && isLearningHeroes && homeNotionEmpty) {
      reloadHomeNotionRef.current()
    }
  }, [notionConnected, isLearningHeroes, homeNotionEmpty, state.lastSyncedAt])
  useEffect(() => {
    if (
      isLearningHeroes &&
      !homeNotion.unmapped &&
      !homeNotion.error &&
      homeNotion.tasks.length > 0 &&
      homeNotion.tasks.length < 100 &&
      Boolean(homeNotion.nextCursor) &&
      !homeNotion.loading &&
      !homeNotion.loadingMore
    ) {
      loadMoreHomeNotion()
    }
  }, [
    isLearningHeroes,
    homeNotion.unmapped,
    homeNotion.error,
    homeNotion.tasks.length,
    homeNotion.nextCursor,
    homeNotion.loading,
    homeNotion.loadingMore,
    loadMoreHomeNotion
  ])

  const lhSprintCounts = useMemo<QuiboSprintCounts | null>(() => {
    if (
      !isLearningHeroes ||
      homeNotion.unmapped ||
      homeNotion.error ||
      homeNotion.tasks.length === 0
    ) {
      return null
    }
    let inProgress = 0
    let review = 0
    let notStarted = 0
    let done = 0
    for (const task of homeNotion.tasks) {
      if (task.bucket === 'in_progress') {
        inProgress += 1
      } else if (task.bucket === 'done') {
        done += 1
      } else if (task.status?.toLowerCase().includes('review')) {
        review += 1
      } else {
        notStarted += 1
      }
    }
    return { total: homeNotion.tasks.length, inProgress, review, notStarted, done }
  }, [isLearningHeroes, homeNotion.unmapped, homeNotion.error, homeNotion.tasks])

  return (
    <div
      data-quibo-shell=""
      className="dark flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#0b0b0c] text-[#ececef]"
      style={
        {
          '--background': '#0b0b0c',
          '--foreground': '#ececef',
          '--card': '#131316',
          '--card-foreground': '#ececef',
          '--popover': '#171719',
          '--popover-foreground': '#ececef',
          '--muted': '#1c1c20',
          '--muted-foreground': '#a1a1aa',
          '--accent': '#222226',
          '--accent-foreground': '#ececef',
          '--border': '#232327',
          '--input': '#232327',
          '--tab-bar': '#101012',
          '--tab-active': '#1c1c20',
          '--tab-inactive': 'transparent',
          '--tab-active-foreground': '#ececef',
          '--tab-inactive-foreground': '#6e6e77',
          '--color-tab-bar': '#101012',
          '--color-tab-active-foreground': '#ececef',
          '--color-tab-inactive-foreground': '#6e6e77',
          '--color-pill-bg': 'transparent',
          '--color-pill-hover-bg': '#18181b',
          '--color-pill-active-bg': '#1c1c20',
          '--color-pill-active-bg-unfocused-group': '#18181b',
          '--color-pill-active-fg-unfocused-group': '#a1a1aa'
        } as React.CSSProperties
      }
    >
      <QuiboTopBar
        computers={state.computers}
        activeComputer={state.activeComputer}
        onSelectComputer={state.selectComputer}
        onOpenSettings={() => state.setSection('settings')}
        onOpenSearch={handleOpenSearch}
        health={state.health}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <QuiboOrgRail
          orgs={state.orgs}
          activeOrgName={state.activeOrg?.name ?? null}
          onSelectOrg={(name) => {
            state.selectOrg(name)
            if (state.section === 'settings') {
              state.setSection('home')
            }
          }}
          onAddOrg={() => state.setSection('settings')}
          onOpenSettings={() => state.setSection('settings')}
          settingsActive={state.section === 'settings'}
        />

        <QuiboSidebar
          activeOrg={state.activeOrg}
          snapshot={state.snapshot}
          projects={projects}
          section={state.section}
          onSelectSection={state.setSection}
          onSelectProject={handleSelectProject}
          health={state.health}
          lastSyncedAt={state.lastSyncedAt}
          runningSessionsCount={sessionTabs.length}
          openTasksCount={state.activeOrg?.openTasksCount ?? 0}
        />

        <main
          data-workspace-shell-content=""
          className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#0b0b0c]"
        >
          {state.orgsError ? (
            <div className="m-6 rounded-[10px] border border-[#232327] bg-[#131316] p-6">
              <div className="text-[14px] font-semibold text-[#ececef]">
                Could not reach {state.activeComputer.label}
              </div>
              <p className="mt-1.5 text-[12.5px] text-[#a1a1aa]">{state.orgsError}</p>
              <button
                type="button"
                onClick={() => void state.refreshAll()}
                className="mt-4 rounded-md bg-[#ececef] px-3 py-1.5 text-[12px] font-semibold text-[#0b0b0c]"
              >
                Retry
              </button>
            </div>
          ) : state.section === 'home' ? (
            <QuiboControlRoomHome
              activeComputer={state.activeComputer}
              activeOrg={state.activeOrg}
              snapshot={state.snapshot}
              sprintCounts={lhSprintCounts}
              health={state.health}
              automations={state.automations}
              claudeLimits={state.claudeLimits}
              runningSessions={runningSessionsForHome}
              busyActionId={state.busyActionId}
              actionNotice={state.actionNotice}
              onNavigate={state.setSection}
              onApprove={(id) => void state.decideApproval(id, 'approved')}
              onRefresh={() => void state.refreshAll()}
            />
          ) : state.section === 'needs-you' ? (
            <QuiboNeedsYouView
              activeOrg={state.activeOrg}
              snapshot={state.snapshot}
              busyActionId={state.busyActionId}
              actionNotice={state.actionNotice}
              onDecide={(id, decision) => void state.decideApproval(id, decision)}
              onLaunchTicket={(ticketId) => void state.launchTicket(ticketId)}
              onRefresh={() => void state.refreshAll()}
            />
          ) : state.section === 'tasks' ? (
            <QuiboTasksView
              target={state.target}
              activeOrg={state.activeOrg}
              snapshot={state.snapshot}
              onOpenExternal={handleOpenExternal}
              onRefreshEngine={() => void state.refreshAll()}
            />
          ) : state.section === 'agents' ? null : state.section === 'automations' ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{automationsSlot}</div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{settingsSlot}</div>
          )}
          <div
            className={agentsVisible ? 'flex min-h-0 flex-1 overflow-hidden' : 'hidden'}
            aria-hidden={!agentsVisible}
          >
            <QuiboAgentsView
              activeComputer={state.activeComputer}
              activeOrg={state.activeOrg}
              snapshot={state.snapshot}
              sessionTabs={sessionTabs}
              onSelectSession={handleSelectSession}
              onNewSession={handleNewSession}
              onNavigate={state.setSection}
              terminalSlot={renderTerminalSlot(agentsVisible && sessionTabs.length > 0)}
            />
          </div>
        </main>
      </div>

      <QuiboStatusBar
        activeComputer={state.activeComputer}
        health={state.health}
        claudeLimits={state.claudeLimits}
        runningAgentsCount={runningAgentsCount}
      />
    </div>
  )
}
