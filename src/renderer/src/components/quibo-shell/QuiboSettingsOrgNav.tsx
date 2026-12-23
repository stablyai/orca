import type React from 'react'
import {
  GitBranch,
  Info,
  KeyRound,
  Plug,
  Server,
  Users,
  Wallet,
  type LucideIcon
} from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { QuiboOrgPageId } from './use-quibo-settings-window'

export type QuiboOrgNavPage = {
  id: QuiboOrgPageId
  icon: LucideIcon
  label: string
  /** More words the settings search finds the page by. */
  keywords: string
}

export function quiboOrgNavPages(t: Translate): QuiboOrgNavPage[] {
  return [
    {
      id: 'overview',
      icon: Info,
      label: t('quibo.shell.orgPages.overview', 'Overview'),
      keywords: t('quibo.shell.orgPages.overviewKeywords', 'auto-start engine address AI account')
    },
    {
      id: 'members',
      icon: Users,
      label: t('quibo.shell.orgPages.members', 'Members & roles'),
      keywords: t('quibo.shell.orgPages.membersKeywords', 'people permissions')
    },
    {
      id: 'workflows',
      icon: GitBranch,
      label: t('quibo.shell.orgPages.workflows', 'Workflows'),
      keywords: t('quibo.shell.orgPages.workflowsKeywords', 'steps approval')
    },
    {
      id: 'secrets',
      icon: KeyRound,
      label: t('quibo.shell.orgPages.secrets', 'Secrets'),
      keywords: t('quibo.shell.orgPages.secretsKeywords', 'apps environment variables')
    },
    {
      id: 'integrations',
      icon: Plug,
      label: t('quibo.shell.orgMenu.integrations', 'Integrations'),
      keywords: t('quibo.shell.orgPages.integrationsKeywords', 'Notion token')
    },
    {
      id: 'remote-hosts',
      icon: Server,
      label: t('quibo.shell.orgMenu.remoteHosts', 'Remote hosts'),
      keywords: t('quibo.shell.orgPages.remoteHostsKeywords', 'computers CPU RAM')
    },
    {
      id: 'budgets',
      icon: Wallet,
      label: t('quibo.shell.orgMenu.budgets', 'Budgets'),
      keywords: t('quibo.shell.orgPages.budgetsKeywords', 'costs usage')
    }
  ]
}

export function searchOrgNavPages(
  pages: readonly QuiboOrgNavPage[],
  query: string
): QuiboOrgNavPage[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return pages.filter(({ label, keywords }) => {
    const text = `${label} ${keywords}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/** The first group of the settings sidebar, styled as Orca's own groups below it. */
export function QuiboSettingsOrgNav({
  pages,
  current,
  searching,
  onOpen
}: {
  pages: readonly QuiboOrgNavPage[]
  current: QuiboOrgPageId | null
  searching: boolean
  onOpen: (page: QuiboOrgPageId) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const group = t('quibo.shell.orgPages.group', 'Organisation')
  return pages.length > 0 ? (
    <nav aria-label={group} className={cn('space-y-1', searching && 'px-3 pb-2')}>
      <p className="px-3 text-xs font-medium text-worktree-sidebar-foreground/65">{group}</p>
      <div className="flex flex-col gap-0.5">
        {pages.map(({ id, icon: Icon, label }) => {
          const active = id === current
          return (
            <button
              key={id}
              type="button"
              data-testid={`quibo-org-page-${id}`}
              aria-current={active ? 'page' : undefined}
              // Orca scrolls the first current row of its sidebar into view.
              data-current={active}
              onClick={() => onOpen(id)}
              className={cn(
                'flex min-h-8 w-full items-center gap-2 rounded-md px-3 py-1 text-left text-[13px] leading-5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
                active
                  ? 'bg-worktree-sidebar-accent font-medium text-worktree-sidebar-accent-foreground'
                  : 'text-worktree-sidebar-foreground/80 hover:bg-worktree-sidebar-accent/70 hover:text-worktree-sidebar-foreground'
              )}
            >
              <Icon
                className={cn('size-4 shrink-0', !active && 'text-worktree-sidebar-foreground/65')}
              />
              <span className="min-w-0 wrap-anywhere">{label}</span>
            </button>
          )
        })}
      </div>
    </nav>
  ) : null
}
