import React, { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store/index'
import { getEffectiveKeybindingsForAction } from '../../../../../shared/keybindings/effective'
import { formatKeybindingList } from '../../../../../shared/keybindings/formatting'

const LazyTabBarSwitchPopoverContent = lazyWithPreload(
  () =>
    import('./TabBarSwitchPopoverContent').then((module) => ({
      default: module.TabBarSwitchPopoverContent
    })),
  { reloadKey: 'tab-bar-switch-popover-content' }
)

function readSwitchShortcut(): string {
  const platform = getShortcutPlatform()
  const bindings = getEffectiveKeybindingsForAction(
    'tab.previousRecent',
    platform,
    useAppStore.getState().keybindings
  )
  return (
    formatKeybindingList(bindings.slice(0, 1), platform) ||
    (platform === 'darwin' ? '⌃⇥' : 'Ctrl+Tab')
  )
}

export function TabBarSwitchButton({
  worktreeId,
  tabCount,
  hideClassName
}: {
  worktreeId: string
  tabCount: number
  hideClassName?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [tooltipShortcut, setTooltipShortcut] = useState<string | null>(null)

  if (tabCount < 2) {
    return null
  }

  const label = t('auto.components.tab.bar.RecentTabSwitcher.329638ff6f', 'Switch Tab')

  const preloadAndReadShortcut = (): void => {
    LazyTabBarSwitchPopoverContent.preload()
    setTooltipShortcut(readSwitchShortcut())
  }

  return (
    <Popover open={open} onOpenChange={setOpen} modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={cn(
                'my-auto ml-0.5 flex h-pill w-pill shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                open && 'bg-pill-hover-bg text-foreground',
                hideClassName
              )}
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              aria-label={label}
              data-testid="tab-bar-switch-button"
              onPointerEnter={preloadAndReadShortcut}
              onFocus={preloadAndReadShortcut}
            >
              <ChevronDown className="size-3.5" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          <span>{label}</span>
          {tooltipShortcut ? (
            <span className="ml-1.5 font-mono opacity-70">{tooltipShortcut}</span>
          ) : null}
        </TooltipContent>
      </Tooltip>
      {open ? (
        <React.Suspense fallback={null}>
          <LazyTabBarSwitchPopoverContent worktreeId={worktreeId} onClose={() => setOpen(false)} />
        </React.Suspense>
      ) : null}
    </Popover>
  )
}
