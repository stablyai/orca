import { useAppStoreFields } from '@/store/use-app-store-keys'
import { Network } from 'lucide-react'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME } from '../sidebar/chrome/sidebar-nav-controls'
import { useDefaultFleetRequest } from './fleet-coordinators'

/** The Fleet page's sidebar row; mounted only while the experiment is on. */
export default function FleetSidebarEntry(): React.JSX.Element {
  const t = useTranslate()
  const openFleetPage = appStoreActions.openFleetPage
  const defaultRequest = useDefaultFleetRequest()
  // The page picks its host itself, so the row is current whichever host it shows.
  const active = useAppStoreFields(['activeView'], (s) => s.activeView === 'fleet')
  return (
    <button
      type="button"
      onClick={() => openFleetPage(defaultRequest)}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors',
        active
          ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
          : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8'
      )}
    >
      <Network
        className={cn('size-4 shrink-0', !active && SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME)}
        strokeWidth={active ? 2.25 : 1.75}
      />
      <span className="flex-1">{t('fleet.page.title', 'Fleet')}</span>
    </button>
  )
}
