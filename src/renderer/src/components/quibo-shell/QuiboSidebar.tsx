import type React from 'react'
import {
  Bot,
  CheckSquare,
  ChevronRight,
  Home,
  KeyRound,
  LayoutGrid,
  Waypoints,
  Workflow,
  Zap
} from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboMachineHealth,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import { WorkersPlaceholder } from './HealthPlaceholder'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { QuiboNavCountLabel } from './QuiboNavCountLabel'
import type { QuiboNavCounts } from './quibo-nav-counts'
import { QuiboOrgHeader, type QuiboOrgHeaderProps } from './QuiboOrgHeader'
import { resolveLiveAgentCount } from './quibo-live-agent-count'
import type { QuiboSectionId } from './quibo-shell-types'
import { useQuiboSidebarMore } from './use-quibo-sidebar-more'

type QuiboSidebarProps = {
  activeOrg: QuiboOrgSummary | null
  /** The organisation header; its organisation is `activeOrg`. */
  header: Omit<QuiboOrgHeaderProps, 'activeOrg'>
  section: QuiboSectionId
  onSelectSection: (section: QuiboSectionId) => void
  onOpenAccounts: () => void
  health: QuiboMachineHealth | null
  healthChecking: boolean
  lastSyncedAt: number | null
  runningSessionsCount: number
  /** Agents that wait for a person; the counts above leave them out. */
  waitingAgentsCount?: number
  counts?: QuiboNavCounts
  /** The list above the sections. */
  top?: React.ReactNode
  /** Lists below the sections. */
  children?: React.ReactNode
}

type NavItem = {
  id: QuiboSectionId | 'accounts'
  label: string
  icon: React.JSX.Element
  badge?: React.JSX.Element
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
  header,
  section,
  onSelectSection,
  onOpenAccounts,
  health,
  healthChecking,
  lastSyncedAt,
  runningSessionsCount,
  waitingAgentsCount = 0,
  counts,
  top,
  children
}: QuiboSidebarProps): React.JSX.Element {
  const t = useTranslate()
  const agentsCount = resolveLiveAgentCount(
    activeOrg?.runningAgentsCount ?? 0,
    runningSessionsCount
  )
  const [moreOpen, setMoreOpen] = useQuiboSidebarMore()
  const moreActive = section === 'automations'

  const navItems: NavItem[] = [
    {
      id: 'home',
      label: t('quibo.shell.nav.home', 'Home'),
      icon: <Home className="size-3.5 shrink-0" />
    },
    {
      id: 'tasks',
      label: t('quibo.shell.nav.tasks', 'Tasks'),
      icon: <CheckSquare className="size-3.5 shrink-0" />,
      badge: counts?.tasks && <QuiboNavCountLabel count={counts.tasks} />
    },
    {
      id: 'agents',
      label: t('quibo.shell.nav.agents', 'Agents'),
      icon: <Bot className="size-3.5 shrink-0" />,
      badge:
        agentsCount > 0 || waitingAgentsCount > 0 ? (
          <span className="inline-flex items-center gap-1.5">
            {agentsCount > 0 ? (
              <span
                data-testid="quibo-sidebar-agents-running"
                title={t('quibo.shell.agents.runningCount', '{{count}} agents running', {
                  count: agentsCount,
                  defaultValue_one: '{{count}} agent running'
                })}
                className="inline-flex items-center gap-1 text-xs text-status-success tabular-nums"
              >
                <span aria-hidden className="size-1.5 rounded-full bg-status-success" />
                {agentsCount}
              </span>
            ) : null}
            {waitingAgentsCount > 0 ? <QuiboAgentWaitingBadge count={waitingAgentsCount} /> : null}
          </span>
        ) : activeOrg ? (
          <QuiboNavCountLabel count={{ value: activeOrg.online ? 0 : null }} />
        ) : undefined
    },
    {
      id: 'factory',
      label: t('quibo.shell.nav.factory', 'Pipeline'),
      icon: <Workflow className="size-3.5 shrink-0" />,
      badge: counts?.factory && <QuiboNavCountLabel count={counts.factory} />
    },
    {
      id: 'workflows',
      label: t('quibo.shell.nav.workflows', 'Workflows'),
      icon: <Waypoints className="size-3.5 shrink-0" />
    },
    {
      id: 'apps',
      label: t('quibo.shell.nav.apps', 'Apps'),
      icon: <LayoutGrid className="size-3.5 shrink-0" />,
      badge: counts?.apps && <QuiboNavCountLabel count={counts.apps} />
    }
  ]
  const moreItems: NavItem[] = [
    {
      id: 'automations',
      label: t('quibo.shell.nav.automations', 'Automations'),
      icon: <Zap className="size-3.5 shrink-0" />
    },
    {
      id: 'accounts',
      label: t('quibo.shell.nav.accounts', 'Accounts'),
      icon: <KeyRound className="size-3.5 shrink-0" />
    }
  ]
  const renderItem = ({ id, label, icon, badge }: NavItem): React.JSX.Element => {
    const isActive = section === id
    return (
      <button
        key={id}
        type="button"
        data-testid={`quibo-nav-${id}`}
        aria-current={isActive ? 'page' : undefined}
        onClick={() => (id === 'accounts' ? onOpenAccounts() : onSelectSection(id))}
        className={`flex w-full items-center gap-2 rounded-md px-2.5 py-[7px] text-left text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
          isActive
            ? 'bg-accent font-medium text-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground'
        }`}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {badge ?? null}
      </button>
    )
  }

  return (
    <aside
      data-quibo-sidebar=""
      className="flex w-[220px] shrink-0 flex-col border-r border-[#232327] bg-[#171719] select-none"
    >
      <QuiboOrgHeader activeOrg={activeOrg} {...header} />

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-2 scrollbar-sleek">
        {top}
        <nav aria-label={t('quibo.shell.nav.label', 'Sections')} className="flex flex-col gap-0.5">
          {navItems.map(renderItem)}
          {/* The active section stays visible, so More cannot close over it. */}
          <Collapsible
            open={moreOpen || moreActive}
            onOpenChange={setMoreOpen}
            disabled={moreActive}
          >
            <CollapsibleTrigger asChild>
              <button
                type="button"
                data-testid="quibo-nav-more"
                className="group flex w-full items-center gap-2 rounded-md px-2.5 py-[7px] text-left text-[13px] text-muted-foreground outline-none transition-colors enabled:hover:bg-accent enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronRight className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
                {t('quibo.shell.nav.more', 'More')}
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-0.5 flex flex-col gap-0.5">{moreItems.map(renderItem)}</div>
            </CollapsibleContent>
          </Collapsible>
        </nav>
        {children}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-[#1c1c20] px-3.5 py-2.5 font-mono text-[11px] text-[#6e6e77]">
        <span data-testid="quibo-sidebar-workers">
          {health ? (
            t('quibo.shell.sidebar.agentsRunning', 'Agents running: {{active}}', {
              active: agentsCount
            })
          ) : (
            <WorkersPlaceholder checking={healthChecking} of="agents" />
          )}
        </span>
        <span>
          {activeOrg?.online === false
            ? t('quibo.shell.sidebar.notSynced', 'Not synced')
            : syncedLabel(t, lastSyncedAt)}
        </span>
      </div>
    </aside>
  )
}
