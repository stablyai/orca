import { Factory } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useFactoryAvailable } from '../factory-page/use-factory-available'
import { SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME } from '../sidebar/chrome/sidebar-nav-controls'

/** The sidebar's Factory row, shown while the Factory plugin is enabled. */
export function QuiboFactoryNavItem(): React.JSX.Element | null {
  const t = useTranslate()
  const available = useFactoryAvailable()
  const active = useAppStoreKey('activeView') === 'factory'
  if (!available) {
    return null
  }
  return (
    <button
      type="button"
      onClick={appStoreActions.openFactoryPage}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors',
        active
          ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
          : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8'
      )}
    >
      <Factory
        className={cn('size-4 shrink-0', !active && SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME)}
        strokeWidth={active ? 2.25 : 1.75}
      />
      <span className="flex-1">{t('app.factoryPage.title', 'Factory')}</span>
    </button>
  )
}
