import { sortableDragAnnouncements } from '@/lib/sortable-drag-announcements'
import type { Announcements } from '@dnd-kit/core'
import type { Translate } from '@/i18n/use-translate'
import type { ActivityBarItem } from './activity-bar-buttons'

/** The name a drag announcement uses for a tab: its accessible name, which tells colliding
 *  plugin panels apart, rather than its id. */
export function activityBarDragName(
  items: readonly ActivityBarItem[],
  id: string | number
): string {
  const item = items.find((candidate) => candidate.id === id)
  return item ? (item.accessibleTitle ?? item.title) : ''
}

// Screen-reader announcements for dragging a tab.
export function activityBarDragAnnouncements(
  items: readonly ActivityBarItem[],
  t: Translate
): Announcements {
  return sortableDragAnnouncements((id) => activityBarDragName(items, id), t)
}
