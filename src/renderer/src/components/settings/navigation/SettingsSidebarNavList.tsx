import { useEffect, useRef } from 'react'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type {
  SettingsNavIcon,
  SettingsNavInstallStatus
} from '@/components/settings/navigation/settings-navigation-types'
import type { Bot } from '../../../../../shared/bot-types'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatar } from '../../bots/BotAvatar'
import { WorkspaceCleanupNavProgress } from '../../workspace-cleanup/removal/run/WorkspaceCleanupNavProgress'
import { CompactNavLabelTooltip } from './CompactNavLabelTooltip'
import { scrollActiveSettingsNavItemIntoView } from './settings-navigation-foundations'
import { useCompactNavPillFit } from './use-compact-nav-pill-fit'
import { SettingsProjectGroupNav, useSettingsProjectSuffixes } from './SettingsProjectGroupNav'
import type { SettingsProjectNavSection } from './SettingsProjectNavRow'
import type { SettingsProjectTreeNode } from './settings-project-tree'
import type { SettingsProjectHostSelection } from './settings-project-list'

export type NavSection = {
  id: string
  title: string
  icon: SettingsNavIcon
  badge?: string
  installStatus?: SettingsNavInstallStatus
  bot?: Pick<Bot, 'id' | 'name' | 'avatar' | 'hostId'>
}

export type NavGroup = {
  id: string
  title: string
  sections: NavSection[]
}

type VisibleInstallStatus = Extract<
  SettingsNavInstallStatus,
  'update-available' | 'needs-attention'
>

function isVisibleInstallStatus(
  status: SettingsNavInstallStatus | undefined
): status is VisibleInstallStatus {
  return status === 'update-available' || status === 'needs-attention'
}

/** The section and project rows of the Settings sidebar (not rendered while searching). */
export function SettingsSidebarNavList({
  generalGroups,
  repoSections,
  projectTree,
  collapsedGroupIds,
  onToggleGroup,
  activeCheckout,
  revealRequestTick,
  activeSectionId,
  compact,
  setupRowVisible,
  onSelect,
  onPreloadSection
}: {
  generalGroups: NavGroup[]
  repoSections: SettingsProjectNavSection[]
  projectTree: readonly SettingsProjectTreeNode[]
  collapsedGroupIds: ReadonlySet<string>
  onToggleGroup: (groupId: string) => void
  activeCheckout?: ProjectHostSetup
  revealRequestTick: number
  activeSectionId: string
  compact: boolean
  /** The checklist row above this list; showing or hiding it moves the list. */
  setupRowVisible: boolean
  onSelect: (sectionId: string, checkout?: SettingsProjectHostSelection) => void
  onPreloadSection?: (sectionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = useRef<HTMLDivElement>(null)
  const projectSuffixes = useSettingsProjectSuffixes(repoSections)
  // Keep the active section in view when it, the list or the row above it changes, and when the layout
  // crosses the compact breakpoint: the same list then scrolls in a different container (the list itself
  // wide, the drawer compact), whose offset was left by an earlier selection. The list isn't rendered while
  // searching, so a search never runs this.
  useEffect(() => {
    const list = listRef.current
    const container = compact ? (list?.closest('nav') ?? list) : list
    scrollActiveSettingsNavItemIntoView(container)
    const frameId = requestAnimationFrame(() => scrollActiveSettingsNavItemIntoView(container))
    return () => cancelAnimationFrame(frameId)
  }, [
    activeSectionId,
    activeCheckout,
    revealRequestTick,
    setupRowVisible,
    repoSections.length,
    projectTree.length,
    compact
  ])
  useCompactNavPillFit(listRef, compact)
  const navItemClassName = (isActive: boolean): string =>
    cn(
      'flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-[13px] outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-worktree-sidebar-ring/50',
      isActive
        ? 'bg-worktree-sidebar-accent font-medium text-worktree-sidebar-accent-foreground ring-1 ring-worktree-sidebar-ring/25'
        : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-accent/60 hover:text-worktree-sidebar-foreground'
    )
  const installStatusLabel = (status: VisibleInstallStatus): string => {
    switch (status) {
      case 'update-available':
        return t(
          'auto.components.skills.SkillFreshnessStatusPill.updateAvailable',
          'Update available'
        )
      case 'needs-attention':
        return t('auto.components.skills.SkillFreshnessStatusPill.needsAttention', 'Review skill')
    }
  }
  const installStatusClassName =
    'ml-auto shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:text-amber-300'

  return (
    <div
      ref={listRef}
      data-settings-drawer-list=""
      className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek px-3 pt-1 pb-4"
    >
      <div className="space-y-5">
        {generalGroups.map((group) => (
          <div key={group.id} className="space-y-2">
            <p className="px-3 text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
              {group.title}
            </p>
            <div className="space-y-1">
              {group.sections
                .filter((section) => section.id !== 'setup-guide')
                .map((section) => {
                  const Icon = section.icon
                  const isActive = activeSectionId === section.id

                  return (
                    <CompactNavLabelTooltip
                      key={section.id}
                      enabled={compact}
                      label={section.title}
                    >
                      <button
                        aria-current={isActive ? 'page' : undefined}
                        data-current={isActive ? 'true' : undefined}
                        data-settings-nav-row=""
                        onPointerEnter={() => onPreloadSection?.(section.id)}
                        onFocus={() => onPreloadSection?.(section.id)}
                        onClick={() => onSelect(section.id)}
                        className={navItemClassName(isActive)}
                      >
                        {section.bot ? (
                          <BotAvatar bot={section.bot} className="size-4 rounded-[4px] text-3xs" />
                        ) : (
                          <Icon className="size-4 shrink-0" />
                        )}
                        <span data-nav-label="" className="truncate">
                          {section.title}
                        </span>
                        {section.id === 'workspace-cleanup' ? (
                          <WorkspaceCleanupNavProgress />
                        ) : null}
                        {isVisibleInstallStatus(section.installStatus) ? (
                          <span
                            data-nav-pill=""
                            data-install-pill=""
                            className={installStatusClassName}
                          >
                            <span data-install-pill-label="">
                              {installStatusLabel(section.installStatus)}
                            </span>
                          </span>
                        ) : section.badge ? (
                          <span
                            data-nav-pill=""
                            className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider text-muted-foreground"
                          >
                            {section.badge}
                          </span>
                        ) : null}
                      </button>
                    </CompactNavLabelTooltip>
                  )
                })}
            </div>
          </div>
        ))}

        <div className="space-y-2">
          <p className="px-3 text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
            {t('auto.components.settings.SettingsSidebar.5c9669ff9c', 'Projects')}
          </p>

          {projectTree.length > 0 ? (
            <div className="space-y-1">
              <SettingsProjectGroupNav
                nodes={projectTree}
                collapsedGroupIds={collapsedGroupIds}
                onToggleGroup={onToggleGroup}
                activeSectionId={activeSectionId}
                activeCheckout={activeCheckout}
                projectSuffixes={projectSuffixes}
                navItemClassName={navItemClassName}
                onSelectSection={onSelect}
              />
            </div>
          ) : (
            <p className="px-3 text-xs text-muted-foreground">
              {t('auto.components.settings.SettingsSidebar.df38d612b7', 'No projects added yet.')}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
