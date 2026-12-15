import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatar } from '../../bots/BotAvatar'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible'
import { WorkspaceCleanupNavProgress } from '../../workspace-cleanup/removal/run/WorkspaceCleanupNavProgress'
import type { SettingsNavInstallStatus, SettingsNavSection } from './settings-navigation-types'

export type SettingsNavGroupSection = Pick<
  SettingsNavSection,
  'id' | 'title' | 'icon' | 'badge' | 'installStatus' | 'bot'
>

export type SettingsNavGroupModel = {
  id: string
  title: string
  sections: SettingsNavGroupSection[]
}

/** Present when the group's header folds its rows away. */
export type SettingsNavGroupFold = {
  collapsed: boolean
  onToggle: () => void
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

const groupTitleClassName = 'text-xs font-medium text-worktree-sidebar-foreground/65'

const installStatusClassName =
  'ml-auto shrink-0 rounded-full border border-status-warning-border bg-status-warning-background px-1.5 py-0.5 text-3xs font-medium leading-none text-status-warning-foreground'

type SettingsNavGroupProps = {
  group: SettingsNavGroupModel
  activeSectionId: string
  fold?: SettingsNavGroupFold
  navItemClassName: (isActive: boolean) => string
  onSelectSection: (sectionId: string) => void
  onPreloadSection?: (sectionId: string) => void
}

/** One titled group of Settings pages; a fold makes its header a button that hides the rows. */
export function SettingsNavGroup({
  group,
  activeSectionId,
  fold,
  navItemClassName,
  onSelectSection,
  onPreloadSection
}: SettingsNavGroupProps): React.JSX.Element {
  const t = useTranslate()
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
  const rows = (
    <div>
      {group.sections
        .filter((section) => section.id !== 'setup-guide')
        .map((section) => {
          const Icon = section.icon
          const isActive = activeSectionId === section.id

          return (
            <button
              key={section.id}
              aria-current={isActive ? 'page' : undefined}
              data-current={isActive ? 'true' : undefined}
              onPointerEnter={() => onPreloadSection?.(section.id)}
              onFocus={() => onPreloadSection?.(section.id)}
              onClick={() => onSelectSection(section.id)}
              className={navItemClassName(isActive)}
            >
              {section.bot ? (
                <BotAvatar bot={section.bot} className="size-4 rounded-[4px] text-3xs" />
              ) : (
                <Icon
                  className={cn(
                    'size-4 shrink-0',
                    !isActive && 'text-worktree-sidebar-foreground/65'
                  )}
                />
              )}
              <span className="min-w-0 wrap-anywhere">{section.title}</span>
              {section.id === 'workspace-cleanup' ? <WorkspaceCleanupNavProgress /> : null}
              {isVisibleInstallStatus(section.installStatus) ? (
                <span className={installStatusClassName}>
                  {installStatusLabel(section.installStatus)}
                </span>
              ) : section.badge ? (
                <span className="ml-auto shrink-0 rounded-md bg-worktree-sidebar-foreground/5 px-1.5 text-3xs font-medium leading-4 text-worktree-sidebar-foreground/70">
                  {section.badge}
                </span>
              ) : null}
            </button>
          )
        })}
    </div>
  )

  if (!fold) {
    return (
      <div className="space-y-1">
        <p className={cn('px-3', groupTitleClassName)}>{group.title}</p>
        {rows}
      </div>
    )
  }

  return (
    <Collapsible open={!fold.collapsed} onOpenChange={fold.onToggle}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className={cn(
            'flex w-full items-center gap-1 rounded-md -mt-1 px-3 py-1 text-left outline-none transition-colors hover:text-worktree-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
            groupTitleClassName
          )}
        >
          <span className="min-w-0 truncate">{group.title}</span>
          <ChevronDown
            aria-hidden
            className={cn(
              'size-3 shrink-0 transition-transform motion-reduce:transition-none',
              fold.collapsed && '-rotate-90'
            )}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>{rows}</CollapsibleContent>
    </Collapsible>
  )
}
