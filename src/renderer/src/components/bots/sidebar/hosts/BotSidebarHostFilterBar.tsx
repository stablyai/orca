import type React from 'react'
import { Laptop, Server, ServerOff } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  buildBotHostFilterPills,
  type BotSidebarHostItem
} from '#shared/bots/sidebar/bot-sidebar-host-grouping'

const MAX_QUICK_HOST_PILLS = 24

function handlePillArrowKey(event: React.KeyboardEvent<HTMLDivElement>): void {
  if (
    event.key !== 'ArrowLeft' &&
    event.key !== 'ArrowRight' &&
    event.key !== 'Home' &&
    event.key !== 'End'
  ) {
    return
  }
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-bot-host-pill]')
  ]
  const active = document.activeElement
  const currentIndex = active instanceof HTMLButtonElement ? buttons.indexOf(active) : -1
  if (currentIndex === -1 || buttons.length < 2) {
    return
  }
  event.preventDefault()
  const nextIndex =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
  buttons[nextIndex]?.focus()
}

const PILL_BASE_CLASS =
  'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-2xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-worktree-sidebar-ring focus-visible:ring-inset'

const PILL_ACTIVE_CLASS = 'bg-foreground/10 text-foreground'
const PILL_INACTIVE_CLASS =
  'text-muted-foreground hover:bg-worktree-sidebar-accent hover:text-foreground'

/** Compact quick host filter strip at the top of Bots when multiple hosts run bots. */
export function BotSidebarHostFilterBar({
  show = true,
  availableHosts,
  effectiveVisibleHostIds,
  onSelectHost
}: {
  show?: boolean
  availableHosts: readonly BotSidebarHostItem[]
  effectiveVisibleHostIds: readonly ExecutionHostId[] | null
  onSelectHost: (hostId: ExecutionHostId | null) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const bar = buildBotHostFilterPills(availableHosts, effectiveVisibleHostIds)
  if (!show || !bar.showBar) {
    return null
  }
  const items = bar.pills.slice(0, MAX_QUICK_HOST_PILLS)
  const localShort = t('bots.hosts.localShort', 'Local')
  return (
    <div
      role="group"
      data-bot-host-filter-bar=""
      aria-label={t('bots.hosts.filterLabel', 'Filter bots by host')}
      className="scrollbar-none flex shrink-0 items-center gap-1 overflow-x-auto px-2 pt-0.5 pb-1.5"
      onKeyDown={handlePillArrowKey}
    >
      <button
        type="button"
        data-bot-host-pill="all"
        aria-pressed={bar.allActive}
        title={t('auto.components.sidebar.sidebarHostOptions.3e102f111c', 'All hosts')}
        className={cn(PILL_BASE_CLASS, bar.allActive ? PILL_ACTIVE_CLASS : PILL_INACTIVE_CLASS)}
        onClick={() => onSelectHost(null)}
      >
        {t('bots.hosts.filterAll', 'All')}
      </button>
      {items.map((item) => {
        const label = item.isLocal && item.isDefaultLocalLabel ? localShort : item.label
        const title =
          item.duplicateLabel && item.detail ? `${item.label} · ${item.detail}` : item.label
        const disconnected = item.health === 'disconnected'
        return (
          <button
            key={item.id}
            type="button"
            data-bot-host-pill={item.id}
            aria-pressed={item.active}
            title={title}
            className={cn(
              PILL_BASE_CLASS,
              item.active ? PILL_ACTIVE_CLASS : PILL_INACTIVE_CLASS,
              disconnected && !item.active && 'opacity-70'
            )}
            onClick={() => onSelectHost(item.id)}
          >
            {item.isLocal ? (
              <Laptop className="size-3 shrink-0" aria-hidden="true" />
            ) : disconnected ? (
              <ServerOff className="size-3 shrink-0" aria-hidden="true" />
            ) : (
              <Server className="size-3 shrink-0" aria-hidden="true" />
            )}
            <span className="max-w-28 truncate">{label}</span>
          </button>
        )
      })}
    </div>
  )
}
