import type React from 'react'
import { Bot, CheckSquare, Factory, GitBranch, Home, Inbox, Zap } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboProjectSummary
} from '../../../../shared/quibo/control-room-types'
import { WorkersPlaceholder } from './HealthPlaceholder'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { resolveLiveAgentCount } from './quibo-live-agent-count'
import type { QuiboSectionId } from './quibo-shell-types'

export type QuiboSidebarProject = QuiboProjectSummary & { waitingSessions?: number }

type QuiboSidebarProps = {
  activeOrg: QuiboOrgSummary | null
  snapshot: QuiboOrgSnapshot | null
  projects: readonly QuiboSidebarProject[]
  section: QuiboSectionId
  onSelectSection: (section: QuiboSectionId) => void
  onSelectProject: (projectId: string) => void
  health: QuiboMachineHealth | null
  healthChecking: boolean
  lastSyncedAt: number | null
  needsYouCount: number
  runningSessionsCount: number
  /** Agents that wait for a person; the counts above leave them out. */
  waitingAgentsCount?: number
  openTasksCount: number
}

function syncedLabel(t: Translate, lastSyncedAt: number | null): string {
  if (!lastSyncedAt) {
    return t('quibo.shell.sidebar.syncing', 'Syncing…')
  }
  const sec = Math.max(1, Math.round((Date.now() - lastSyncedAt) / 1000))
  if (sec < 60) {
    return t('quibo.shell.sidebar.syncedSeconds', 'Synced {{value}}s', { value: sec })
  }
  return t('quibo.shell.sidebar.syncedMinutes', 'Synced {{value}}m', {
    value: Math.round(sec / 60)
  })
}

export function QuiboSidebar({
  activeOrg,
  snapshot,
  projects,
  section,
  onSelectSection,
  onSelectProject,
  health,
  healthChecking,
  lastSyncedAt,
  needsYouCount,
  runningSessionsCount,
  waitingAgentsCount = 0,
  openTasksCount
}: QuiboSidebarProps): React.JSX.Element {
  const t = useTranslate()
  const agentsCount = resolveLiveAgentCount(
    activeOrg?.runningAgentsCount ?? 0,
    runningSessionsCount
  )
  const tasksCount = Math.max(activeOrg?.openTasksCount ?? 0, openTasksCount)
  const subtitleParts: string[] = []
  if (activeOrg && !activeOrg.online) {
    subtitleParts.push(t('quibo.shell.engine.offline', 'Engine offline'))
  } else if (snapshot?.notionConnected) {
    subtitleParts.push(t('quibo.shell.sidebar.notionConnected', 'Notion connected'))
  } else if (activeOrg) {
    subtitleParts.push(t('quibo.shell.engine.connected', 'Engine connected'))
  }
  if (projects.length > 0) {
    subtitleParts.push(
      t('quibo.shell.sidebar.repos', '{{count}} repos', {
        count: projects.length,
        defaultValue_one: '{{count}} repo'
      })
    )
  }

  const navItems: {
    id: QuiboSectionId
    label: string
    icon: React.JSX.Element
    badge?: React.JSX.Element
  }[] = [
    {
      id: 'home',
      label: t('quibo.shell.nav.home', 'Home'),
      icon: <Home className="size-3.5 shrink-0" />
    },
    {
      id: 'needs-you',
      label: t('quibo.shell.nav.needsYou', 'Needs you'),
      icon: <Inbox className="size-3.5 shrink-0" />,
      badge:
        needsYouCount > 0 ? (
          <span className="inline-flex h-[18px] min-w-[20px] items-center justify-center rounded-full border border-[#f59e0b]/30 bg-[#f59e0b]/15 px-1.5 font-mono text-[11px] font-medium text-[#f59e0b]">
            {needsYouCount}
          </span>
        ) : undefined
    },
    {
      id: 'tasks',
      label: t('quibo.shell.nav.tasks', 'Tasks'),
      icon: <CheckSquare className="size-3.5 shrink-0" />,
      badge:
        tasksCount > 0 ? (
          <span className="inline-flex h-[18px] min-w-[20px] items-center justify-center rounded-full border border-[#232327] bg-[#1c1c20] px-1.5 font-mono text-[11px] text-[#a1a1aa]">
            {tasksCount}
          </span>
        ) : undefined
    },
    {
      id: 'agents',
      label: t('quibo.shell.nav.agents', 'Agents'),
      icon: <Bot className="size-3.5 shrink-0" />,
      badge:
        agentsCount > 0 || waitingAgentsCount > 0 ? (
          <span className="inline-flex items-center gap-1">
            {agentsCount > 0 ? (
              <span
                data-testid="quibo-sidebar-agents-running"
                className="inline-flex h-[18px] items-center gap-1 rounded-full border border-[#34d399]/30 bg-[#34d399]/15 px-1.5 font-mono text-[11px] font-medium text-[#34d399]"
              >
                <span className="size-1.5 rounded-full bg-[#34d399]" />
                {agentsCount}
              </span>
            ) : null}
            {waitingAgentsCount > 0 ? <QuiboAgentWaitingBadge count={waitingAgentsCount} /> : null}
          </span>
        ) : undefined
    },
    {
      id: 'factory',
      label: t('quibo.shell.nav.factory', 'Factory'),
      icon: <Factory className="size-3.5 shrink-0" />
    },
    {
      id: 'automations',
      label: t('quibo.shell.nav.automations', 'Automations'),
      icon: <Zap className="size-3.5 shrink-0" />
    }
  ]

  return (
    <aside
      data-quibo-sidebar=""
      className="flex w-[220px] shrink-0 flex-col border-r border-[#232327] bg-[#171719] select-none"
    >
      <div className="border-b border-[#1c1c20] px-3.5 py-3">
        <div className="truncate text-[13.5px] font-semibold text-[#ececef]">
          {activeOrg?.name ?? t('quibo.shell.sidebar.noOrganisation', 'No organisation')}
        </div>
        <div className="mt-0.5 truncate text-[11px] text-[#6e6e77]">
          {subtitleParts.join(' · ') ||
            t('quibo.shell.sidebar.selectComputer', 'Select a computer or add an org')}
        </div>
      </div>

      <nav className="flex flex-col gap-0.5 p-2">
        {navItems.map((item) => {
          const isActive = section === item.id
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`quibo-nav-${item.id}`}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onSelectSection(item.id)}
              className={`flex w-full items-center gap-2 rounded-md px-2.5 py-[7px] text-left text-[13px] transition-colors ${
                isActive
                  ? 'bg-[#25252a] font-medium text-[#ececef]'
                  : 'text-[#a1a1aa] hover:bg-[#222226] hover:text-[#ececef]'
              }`}
            >
              <span className={isActive ? 'text-[#ececef]' : 'text-[#6e6e77]'}>{item.icon}</span>
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.badge ?? null}
            </button>
          )
        })}
      </nav>

      <div className="mt-2 flex min-h-0 flex-1 flex-col border-t border-[#1c1c20] px-2 pt-3">
        <div className="mb-1.5 px-2 text-[10.5px] font-semibold tracking-[0.06em] text-[#6e6e77] uppercase">
          {t('quibo.shell.sidebar.projects', 'Projects')}
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto scrollbar-sleek">
          {projects.length === 0 ? (
            <div className="px-2 py-1.5 text-[11.5px] text-[#52525b]">
              {t('quibo.shell.sidebar.noRepositories', 'No repositories linked yet')}
            </div>
          ) : (
            projects.map((project) => (
              <button
                key={project.id}
                type="button"
                onClick={() => onSelectProject(project.id)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-[#a1a1aa] transition-colors hover:bg-[#222226] hover:text-[#ececef]"
              >
                <GitBranch className="size-3.5 shrink-0 text-[#6e6e77]" />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                {project.liveSessions > 0 ? (
                  <span className="font-mono text-[11px] text-[#34d399]">
                    {t('quibo.shell.sidebar.liveSessions', '{{count}} live', {
                      count: project.liveSessions
                    })}
                  </span>
                ) : project.branch && !project.waitingSessions ? (
                  <span className="font-mono text-[11px] text-[#52525b]">{project.branch}</span>
                ) : null}
                {project.waitingSessions ? (
                  <QuiboAgentWaitingBadge count={project.waitingSessions} />
                ) : null}
              </button>
            ))
          )}
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-[#1c1c20] px-3.5 py-2.5 font-mono text-[11px] text-[#6e6e77]">
        <span data-testid="quibo-sidebar-workers">
          {health ? (
            t('quibo.shell.sidebar.workers', 'Workers: {{active}} / {{max}}', {
              active: agentsCount,
              max: health.workerSlotsMax
            })
          ) : (
            <WorkersPlaceholder checking={healthChecking} />
          )}
        </span>
        <span>{syncedLabel(t, lastSyncedAt)}</span>
      </div>
    </aside>
  )
}
