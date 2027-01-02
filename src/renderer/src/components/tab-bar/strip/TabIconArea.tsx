import type { ReactNode } from 'react'
import { Pin } from 'lucide-react'

/** A tab's leading icon; collapsed, it is the whole tab and `badge` and the pin sit on its corners. */
export function TabIconArea({
  collapsed,
  isPinned,
  badge,
  children
}: {
  collapsed: boolean
  isPinned: boolean
  badge?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  return (
    <span
      data-tab-icon=""
      className={
        collapsed
          ? 'relative inline-flex size-4 shrink-0 items-center justify-center [&>*]:mr-0'
          : 'contents'
      }
    >
      {children}
      {collapsed && badge ? (
        <span className="pointer-events-none absolute -top-0.5 -right-0.5 inline-flex">
          {badge}
        </span>
      ) : null}
      {collapsed && isPinned ? (
        <Pin
          aria-hidden
          className="pointer-events-none absolute -top-0.5 -left-1 size-2 fill-current text-muted-foreground"
        />
      ) : null}
    </span>
  )
}
