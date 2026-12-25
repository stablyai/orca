// The Inbox page: its header, and the cards under day headings (or why there are none).
import { useTranslate } from '@/i18n/use-translate'
import { InboxDayList } from './InboxDayList'

export function InboxPage<T extends { key: string }>({
  items,
  at,
  render,
  empty
}: {
  items: readonly T[]
  at: (item: T) => number
  render: (item: T) => React.JSX.Element
  /** Why the page shows no card. */
  empty: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2">
        {/* Session History's header title. */}
        <h2 className="truncate text-xs font-semibold text-foreground">
          {t('inbox.tab', 'Inbox')}
        </h2>
      </div>
      <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 py-2">
        {items.length > 0 ? (
          <InboxDayList items={items} at={at} render={render} />
        ) : (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">{empty}</p>
        )}
      </div>
    </div>
  )
}
