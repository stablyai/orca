import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { WorkspaceCleanupNavProgress } from '../../workspace-cleanup/removal/run/WorkspaceCleanupNavProgress'
import type { SettingsNavSection, SettingsNavInstallStatus } from './settings-navigation-types'
import type { SettingsPageRow } from './settings-pages'

type NavSection = Pick<SettingsNavSection, 'id' | 'title' | 'icon' | 'badge' | 'installStatus'>

export type SettingsSidebarPage = Pick<
  SettingsPageRow,
  'id' | 'title' | 'icon' | 'badge' | 'installStatus'
> & { members: readonly NavSection[]; children: readonly NavSection[] }

export type SettingsSidebarPageGroup = {
  id: string
  title: string | null
  pages: SettingsSidebarPage[]
}

type RowNavProps = {
  activeSectionId: string
  navItemClassName: (isActive: boolean) => string
  onSelectSection: (sectionId: string) => void
  onPreloadSection?: (sectionId: string) => void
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

export function SettingsInstallStatusBadge({
  status
}: {
  status: SettingsNavInstallStatus | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!isVisibleInstallStatus(status)) {
    return null
  }
  return (
    <span className="ml-auto shrink-0 rounded-full border border-status-warning-border bg-status-warning-background px-1.5 py-0.5 text-3xs font-medium leading-none text-status-warning-foreground">
      {status === 'update-available'
        ? t('auto.components.skills.SkillFreshnessStatusPill.updateAvailable', 'Update available')
        : t('auto.components.skills.SkillFreshnessStatusPill.needsAttention', 'Review skill')}
    </span>
  )
}

function SettingsSidebarRowContent({
  item,
  isActive,
  trailing
}: {
  item: Pick<NavSection, 'icon' | 'title' | 'badge' | 'installStatus'>
  isActive: boolean
  trailing?: React.ReactNode
}): React.JSX.Element {
  const Icon = item.icon
  return (
    <>
      <Icon
        className={cn(
          'size-4 shrink-0',
          !isActive && 'text-worktree-sidebar-foreground opacity-65 forced-colors:opacity-100'
        )}
      />
      <span className="min-w-0 wrap-anywhere">{item.title}</span>
      {trailing}
      {isVisibleInstallStatus(item.installStatus) ? (
        <SettingsInstallStatusBadge status={item.installStatus} />
      ) : item.badge ? (
        <span className="ml-auto shrink-0 rounded-md bg-worktree-sidebar-foreground/5 px-1.5 text-3xs font-medium leading-4 text-worktree-sidebar-foreground/70">
          {item.badge}
        </span>
      ) : null}
    </>
  )
}

export function SettingsSidebarPageItem({
  page,
  ...nav
}: RowNavProps & { page: SettingsSidebarPage }): React.JSX.Element {
  const isActive = [...page.members, ...page.children].some(
    (section) => section.id === nav.activeSectionId
  )
  const preload = (): void => nav.onPreloadSection?.(page.members[0].id)
  return (
    <button
      aria-current={isActive ? 'page' : undefined}
      data-current={isActive ? 'true' : undefined}
      onPointerEnter={preload}
      onFocus={preload}
      onClick={() => nav.onSelectSection(page.members[0].id)}
      className={nav.navItemClassName(isActive)}
    >
      <SettingsSidebarRowContent
        item={page}
        isActive={isActive}
        trailing={
          page.members.some((section) => section.id === 'workspace-cleanup') ? (
            <WorkspaceCleanupNavProgress />
          ) : null
        }
      />
    </button>
  )
}

export function SettingsSidebarPageGroups({
  groups,
  topGroupEnd,
  ...nav
}: RowNavProps & {
  groups: readonly SettingsSidebarPageGroup[]
  /** A row after the untitled first group's pages, such as the onboarding checklist. */
  topGroupEnd?: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      {groups.map((group) => (
        <div key={group.id} className="space-y-1">
          {group.title ? (
            <p className="px-3 text-xs font-medium text-worktree-sidebar-foreground/65">
              {group.title}
            </p>
          ) : null}
          <div className="flex flex-col gap-0.5">
            {group.pages.map((page) => (
              <SettingsSidebarPageItem key={page.id} page={page} {...nav} />
            ))}
            {group.id === 'top' ? topGroupEnd : null}
          </div>
        </div>
      ))}
    </>
  )
}
