import { createPortal } from 'react-dom'
import { FileText, GitCompare, GitGraph, Globe2, MessageSquare, TerminalSquare } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatSimulatorTabLabel } from '@/lib/simulator/tabs/simulator-tab-label'
import type { RecentTabSwitcherItem } from './recent-tab-switching'

function TabIcon({ item }: { item: RecentTabSwitcherItem }): React.JSX.Element {
  const className = 'size-3.5 shrink-0 text-muted-foreground'
  if (item.agent) {
    return (
      <span className="inline-flex shrink-0" data-agent-icon={item.agent} aria-hidden="true">
        <AgentIcon agent={item.agent} size={14} executionHostId={item.agentHostId} />
      </span>
    )
  }
  if (item.type === 'terminal') {
    return <TerminalSquare className={className} />
  }
  if (item.type === 'browser') {
    return <Globe2 className={className} />
  }
  if (item.contentType === 'agent-session') {
    return <MessageSquare className={className} />
  }
  if (item.contentType === 'git-graph') {
    return <GitGraph className={className} />
  }
  if (
    item.contentType === 'diff' ||
    item.contentType === 'conflict-review' ||
    item.contentType === 'check-details'
  ) {
    return <GitCompare className={className} />
  }
  return <FileText className={className} />
}

export function RecentTabSwitcherOverlay({
  items,
  selectedIndex
}: {
  items: readonly RecentTabSwitcherItem[]
  selectedIndex: number
}): React.JSX.Element {
  const t = useTranslate()
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[100] flex items-start justify-center pt-[12vh]">
      <div
        className="w-[min(22.5rem,calc(100vw-3rem))] overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-floating"
        role="listbox"
        aria-label={t('auto.components.tab.bar.RecentTabSwitcher.07ad4cd0b7', 'Switch tabs')}
      >
        <div className="border-b border-border px-2 py-1 text-2xs font-semibold text-muted-foreground">
          {t('auto.components.tab.bar.RecentTabSwitcher.329638ff6f', 'Switch Tab')}
        </div>
        <div className="max-h-[min(18rem,60vh)] overflow-hidden py-0.5">
          {items.map((item, index) => {
            const selected = index === selectedIndex
            return (
              <div
                key={item.key}
                role="option"
                aria-selected={selected}
                className={cn(
                  'flex h-6 items-center gap-1.5 px-2 text-xs',
                  selected && 'bg-popover-foreground/8 dark:bg-popover-foreground/14'
                )}
              >
                <TabIcon item={item} />
                <span className="min-w-0 flex-1 truncate">
                  {item.contentType === 'simulator'
                    ? formatSimulatorTabLabel(item.label, t)
                    : item.label}
                </span>
                {item.ownerWindowKey ? <WindowMarkerBadge windowKey={item.ownerWindowKey} /> : null}
                {item.isDirty === true ? (
                  <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
                ) : null}
              </div>
            )
          })}
        </div>
      </div>
    </div>,
    document.body
  )
}
