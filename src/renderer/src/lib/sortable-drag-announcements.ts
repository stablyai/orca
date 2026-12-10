import type { Announcements } from '@dnd-kit/core'
import type { Translate } from '@/i18n/use-translate'

export function sortableDragAnnouncements(
  title: (id: string | number) => string,
  t: Translate
): Announcements {
  return {
    onDragStart: ({ active }) =>
      t('activityBar.dragStart', 'Picked up {{name}}', { name: title(active.id) }),
    onDragOver: ({ active, over }) =>
      over
        ? t('activityBar.dragOver', '{{name}} over {{target}}', {
            name: title(active.id),
            target: title(over.id)
          })
        : undefined,
    onDragEnd: ({ active }) =>
      t('activityBar.dragEnd', 'Dropped {{name}}', { name: title(active.id) }),
    onDragCancel: ({ active }) =>
      t('activityBar.dragCancel', 'Cancelled moving {{name}}', { name: title(active.id) })
  }
}
