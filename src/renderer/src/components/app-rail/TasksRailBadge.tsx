import React, { useSyncExternalStore } from 'react'
import { List } from 'lucide-react'
import {
  readBotItemsNeedingOwner,
  readBots,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { useTranslate } from '@/i18n/use-translate'

function readTotalNeedsYouCount(): number {
  let total = 0
  for (const bot of readBots()) {
    total += readBotItemsNeedingOwner(bot) ?? 0
  }
  return total
}

/** Leaf badge on the left-rail Tasks icon showing total Needs-you bot tasks across all hosts. */
export const TasksRailBadge = React.memo(function TasksRailBadge(): React.JSX.Element | null {
  const t = useTranslate()
  const count = useSyncExternalStore(
    subscribeToBotChanges,
    readTotalNeedsYouCount,
    readTotalNeedsYouCount
  )
  if (count <= 0) {
    return null
  }
  const label = count > 99 ? '99+' : String(count)
  return (
    <span
      data-testid="tasks-rail-needs-you-badge"
      aria-label={t('botTasks.rail.needsYouCount', '{{count}} tasks need you', { count })}
      className="pointer-events-none absolute -top-1 -right-1 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-status-warning px-1 text-[10px] font-semibold leading-none tabular-nums text-white shadow-xs"
    >
      {label}
    </span>
  )
})

export function TasksRailIcon(props: {
  size: number
  strokeWidth?: number
  className?: string
  'aria-hidden'?: boolean
}): React.JSX.Element {
  return (
    <>
      <List {...props} />
      <TasksRailBadge />
    </>
  )
}
