import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { TaskStartSplit } from './TaskStartSplit'

/** TaskStartSplit for the icon-only start button of a task row or card, borderless until hover.
 *  `solid` matches a filled start button. */
export function IconTaskStartSplit({
  children,
  menu,
  solid = false
}: {
  children: React.ReactNode
  menu: React.ReactNode | null
  solid?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <TaskStartSplit
      variant={solid ? 'default' : 'ghost-on-accent'}
      size="icon-xs"
      className="w-4"
      surface={solid ? undefined : 'quiet'}
      chevronClassName="size-3"
      menuLabel={t('bots.sendTask.moreWorkspaceActions', 'More workspace actions')}
      menu={menu}
    >
      {children}
    </TaskStartSplit>
  )
}
