import React from 'react'
import { Plus } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { TabBarNewTabMenuContentProps } from './TabBarNewTabMenuContent'

const LazyTabBarNewTabMenuContent = lazyWithRetry(
  () =>
    import('./TabBarNewTabMenuContent').then((module) => ({
      default: module.TabBarNewTabMenuContent
    })),
  { reloadKey: 'tab-bar-new-tab-menu-content' }
)

function TabBarNewTabMenuContentHost(
  menuProps: TabBarNewTabMenuContentProps
): React.JSX.Element | null {
  const hasOpened = useLatchedOpen(menuProps.createMenu.newTabMenuOpen)
  if (!hasOpened) {
    return null
  }
  return (
    <React.Suspense fallback={null}>
      <LazyTabBarNewTabMenuContent {...menuProps} />
    </React.Suspense>
  )
}

/** The "+" trigger and its create menu; each strip placement positions the trigger. */
export function TabBarNewTabMenu({
  triggerClassName,
  t,
  ...menuProps
}: TabBarNewTabMenuContentProps & {
  triggerClassName: string
  t: Translate
}): React.JSX.Element {
  const { newTabMenuOpen, setNewTabMenuOpen } = menuProps.createMenu
  return (
    <DropdownMenu
      open={newTabMenuOpen}
      onOpenChange={setNewTabMenuOpen}
      // Why: modal would disable body pointer events, making the Mobile Emulator "Hide" re-enable toast unclickable.
      modal={false}
    >
      <DropdownMenuTrigger asChild>
        <button
          className={cn(
            'flex h-pill w-pill shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring forced-colors:focus-visible:outline-solid! forced-colors:focus-visible:outline-2! forced-colors:focus-visible:outline-offset-1! forced-colors:focus-visible:outline-[Highlight]!',
            triggerClassName
          )}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          title={t('auto.components.tab.bar.TabBar.b1a132357f', 'New tab')}
          aria-label={t('auto.components.tab.bar.TabBar.b1a132357f', 'New tab')}
          data-contextual-tour-target="tab-create-menu"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </DropdownMenuTrigger>
      <TabBarNewTabMenuContentHost {...menuProps} />
    </DropdownMenu>
  )
}
