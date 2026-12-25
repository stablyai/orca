import { cn } from '@/lib/class-names'
import { usePickedSettingsHostName } from '../host-scope/setting-scope-label'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { connectorAskerInitials } from '../../../../../shared/connectors/connector-message-asker-view'
import type { SettingsSidebarPage } from './SettingsSidebarPageNav'

/** The pinned Orca Account row: who is signed in on this computer, or the way to sign in. */
export function SettingsSidebarAccountRow({
  page,
  activeSectionId,
  navItemClassName,
  onSelectSection,
  onPreloadSection
}: {
  page: SettingsSidebarPage
  activeSectionId: string
  navItemClassName: (isActive: boolean) => string
  onSelectSection: (sectionId: string) => void
  onPreloadSection?: (sectionId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  // The page then shows that host's account, not this computer's.
  const showsOtherHost = usePickedSettingsHostName() !== null
  const sectionId = page.members[0].id
  const isActive = sectionId === activeSectionId
  const cloud = !showsOtherHost && authStatus?.state === 'connected' ? authStatus.cloud : undefined
  const initials = connectorAskerInitials(cloud?.displayName || cloud?.email || '')
  const detail = showsOtherHost
    ? null
    : cloud
      ? cloud.email
      : authStatus?.state === 'reconnect-required'
        ? t('auto.components.settings.orcaAccount.signInAgain', 'Sign in again')
        : authStatus?.state === 'local'
          ? t('auto.components.settings.orcaAccount.signIn', 'Sign in to Orca')
          : null
  // A signed-in person is named by their account; otherwise the row names the page.
  const name = cloud?.displayName?.trim()
  const Icon = page.icon
  const preload = (): void => onPreloadSection?.(sectionId)
  return (
    <button
      type="button"
      aria-label={[page.title, name, detail].filter(Boolean).join(', ')}
      aria-current={isActive ? 'page' : undefined}
      data-current={isActive ? 'true' : undefined}
      onPointerEnter={preload}
      onFocus={preload}
      onClick={() => onSelectSection(sectionId)}
      className={cn(navItemClassName(isActive), 'min-h-12 gap-2.5 rounded-lg px-2')}
    >
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-linear-to-b from-worktree-sidebar-foreground/20 to-worktree-sidebar-foreground/10 text-xs font-medium text-worktree-sidebar-foreground ring-1 ring-inset ring-worktree-sidebar-foreground/10"
      >
        {initials || <Icon className="size-4" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-worktree-sidebar-foreground">
          {name || page.title}
        </span>
        {detail ? (
          <span className="block truncate text-xs font-normal leading-4 text-worktree-sidebar-foreground/65">
            {detail}
          </span>
        ) : null}
      </span>
    </button>
  )
}
