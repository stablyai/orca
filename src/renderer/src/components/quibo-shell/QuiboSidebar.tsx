import type React from 'react'
import { Bot, CheckSquare, GitBranch, Home, Inbox, Zap } from 'lucide-react'
import type {
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboProjectSummary
} from '../../../../shared/quibo/control-room-types'
import type { QuiboSectionId } from './quibo-shell-types'

type QuiboSidebarProps = {
  activeOrg: QuiboOrgSummary | null
  snapshot: QuiboOrgSnapshot | null
  projects: readonly QuiboProjectSummary[]
  section: QuiboSectionId
  onSelectSection: (section: QuiboSectionId) => void
  onSelectProject: (projectId: string) => void
  health: QuiboMachineHealth | null
  lastSyncedAt: number | null
  runningSessionsCount: number
  openTasksCount: number
}

function syncedLabel(lastSyncedAt: number | null): string {
  if (!lastSyncedAt) {
    return 'Syncing…'
  }
  const sec = Math.max(1, Math.round((Date.now() - lastSyncedAt) / 1000))
  if (sec < 60) {
    return `Synced ${sec}s`
  }
  return `Synced ${Math.round(sec / 60)}m`
}

export function QuiboSidebar({
  activeOrg,
  snapshot,
  projects,
  section,
  onSelectSection,
  onSelectProject,
  health,
  lastSyncedAt,
  runningSessionsCount,
  openTasksCount
}: QuiboSidebarProps): React.JSX.Element {
  const needsYouCount = activeOrg?.needsYouCount ?? 0
  const agentsCount = Math.max(activeOrg?.runningAgentsCount ?? 0, runningSessionsCount)
  const tasksCount = Math.max(activeOrg?.openTasksCount ?? 0, openTasksCount)
  const subtitleParts: string[] = []
  if (activeOrg && !activeOrg.online) {
    subtitleParts.push('Engine offline')
  } else if (snapshot?.notionConnected) {
    subtitleParts.push('Notion connected')
  } else if (activeOrg) {
    subtitleParts.push('Engine connected')
  }
  if (projects.length > 0) {
    subtitleParts.push(`${projects.length} repos`)
  }

  const navItems: {
    id: QuiboSectionId
    label: string
    icon: React.JSX.Element
    badge?: React.JSX.Element
  }[] = [
    {
      id: 'home',
      label: 'Home',
      icon: <Home className="size-3.5 shrink-0" />
    },
    {
      id: 'needs-you',
      label: 'Needs you',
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
      label: 'Tasks',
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
      label: 'Agents',
      icon: <Bot className="size-3.5 shrink-0" />,
      badge:
        agentsCount > 0 ? (
          <span className="inline-flex h-[18px] items-center gap-1 rounded-full border border-[#34d399]/30 bg-[#34d399]/15 px-1.5 font-mono text-[11px] font-medium text-[#34d399]">
            <span className="size-1.5 rounded-full bg-[#34d399]" />
            {agentsCount}
          </span>
        ) : undefined
    },
    {
      id: 'automations',
      label: 'Automations',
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
          {activeOrg?.name ?? 'No organisation'}
        </div>
        <div className="mt-0.5 truncate text-[11px] text-[#6e6e77]">
          {subtitleParts.join(' · ') || 'Select a computer or add an org'}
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
          Projects
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto scrollbar-sleek">
          {projects.length === 0 ? (
            <div className="px-2 py-1.5 text-[11.5px] text-[#52525b]">
              No repositories linked yet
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
                    {project.liveSessions} live
                  </span>
                ) : project.branch ? (
                  <span className="font-mono text-[11px] text-[#52525b]">{project.branch}</span>
                ) : null}
              </button>
            ))
          )}
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-[#1c1c20] px-3.5 py-2.5 font-mono text-[11px] text-[#6e6e77]">
        <span>
          Workers: {health?.workerSlotsActive ?? agentsCount} / {health?.workerSlotsMax ?? 5}
        </span>
        <span>{syncedLabel(lastSyncedAt)}</span>
      </div>
    </aside>
  )
}
