import React from 'react'
import { ArrowUpDown, Check, ChevronDown, Plus } from 'lucide-react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import type { BotSidebarTab } from '../../../../shared/bots/bot-sidebar-tabs'
import type { BotSidebarTabMeta } from './use-bot-sidebar-tab-signals'

function MenuSignalMark({ signal }: { signal: BotPreviewSignal }): React.JSX.Element | null {
  if (signal === 'attention') {
    return <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-warning" />
  }
  if (signal === 'unread') {
    return <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-unread" />
  }
  if (signal === 'working') {
    return <AgentWorkingSpinner className="size-2.5 shrink-0" />
  }
  return null
}

function OverflowTriggerPip({ signal }: { signal: BotPreviewSignal }): React.JSX.Element | null {
  if (signal === null) {
    return null
  }
  return (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute top-0.5 right-0.5 size-1.5 rounded-full ring-1 ring-worktree-sidebar',
        signal === 'attention'
          ? 'bg-status-warning'
          : signal === 'unread'
            ? 'bg-unread'
            : 'bg-agent-working'
      )}
    />
  )
}

/** Dropdown listing all bot tabs when the horizontal tab strip overflows, with hidden-tab signal rollup. */
export function BotSidebarTabsOverflowMenu({
  tabs,
  activeTabId,
  allCount,
  metaByTabId,
  hiddenSignal,
  canCreateTab,
  onSelectTab,
  onManageTabs,
  onCreateTab
}: {
  tabs: readonly BotSidebarTab[]
  activeTabId: string | null
  allCount: number
  metaByTabId: ReadonlyMap<string, BotSidebarTabMeta>
  hiddenSignal: BotPreviewSignal
  canCreateTab: boolean
  onSelectTab: (tabId: string | null) => void
  onManageTabs: () => void
  onCreateTab: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const baseLabel = t('bots.tabs.allTabsMenu', 'All tabs')
  const signalHint =
    hiddenSignal === 'attention'
      ? t('sidebar.cardSlot.needsYou', 'Needs you')
      : hiddenSignal === 'unread'
        ? t('bots.chats.unread', 'Unread')
        : hiddenSignal === 'working'
          ? t('sidebar.cardSlot.working', 'Working')
          : null
  const label = signalHint ? `${baseLabel} · ${signalHint}` : baseLabel

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              className="relative size-6 shrink-0"
              aria-label={label}
              data-bot-sidebar-tabs-overflow=""
            >
              <ChevronDown className="size-3" />
              <OverflowTriggerPip signal={hiddenSignal} />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="bottom" align="end" sideOffset={4} className="w-52">
        <DropdownMenuItem onSelect={() => onSelectTab(null)}>
          <Check className={cn('size-3.5 shrink-0', activeTabId !== null && 'opacity-0')} />
          <span className="min-w-0 flex-1 truncate">{t('bots.tabs.all', 'All')}</span>
          <span className="text-3xs text-muted-foreground tabular-nums">{allCount}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {tabs.map((tab) => {
          const isActive = activeTabId === tab.id
          const meta = metaByTabId.get(tab.id) ?? { count: 0, signal: null }
          return (
            <DropdownMenuItem key={tab.id} onSelect={() => onSelectTab(tab.id)}>
              <Check className={cn('size-3.5 shrink-0', !isActive && 'opacity-0')} />
              <span className="min-w-0 flex-1 truncate">{tab.name}</span>
              {!isActive && meta.signal ? <MenuSignalMark signal={meta.signal} /> : null}
              <span className="text-3xs text-muted-foreground tabular-nums">{meta.count}</span>
            </DropdownMenuItem>
          )
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onManageTabs}>
          <ArrowUpDown className="size-3.5 shrink-0" />
          {t('bots.tabs.manageMenu', 'Manage tabs…')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canCreateTab} onSelect={onCreateTab}>
          <Plus className="size-3.5 shrink-0" />
          {t('bots.tabs.newTabMenu', 'New tab…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
