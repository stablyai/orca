import { CopyX } from 'lucide-react'
import { useRef } from 'react'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { CLOSE_MULTIPLE_SUBMENU_CLASS } from './tab-context-menu-classes'

// A slow diagonal can cross another row after Radix's pointer grace expires.
function guardSubmenuPath(trigger: HTMLElement | null, submenu: HTMLElement | null) {
  const menu = trigger?.closest<HTMLElement>('[role="menu"]')
  if (!menu || !submenu) {
    return
  }
  let lastX: number | undefined
  const onMove = (event: PointerEvent): void => {
    const previousX = lastX
    lastX = event.clientX
    if (event.pointerType !== 'mouse' || previousX === undefined) {
      return
    }
    const rect = submenu.getBoundingClientRect()
    const toward = event.clientX < rect.left ? event.clientX > previousX : event.clientX < previousX
    if (toward && event.clientY >= rect.top && event.clientY <= rect.bottom) {
      event.preventDefault()
    }
  }
  menu.addEventListener('pointermove', onMove, true)
  return () => menu.removeEventListener('pointermove', onMove, true)
}

export type CloseMultipleSubmenuProps = {
  hasTabsToLeft: boolean
  hasTabsToRight: boolean
  onCloseToLeft: () => void
  onCloseToRight: () => void
  onCloseOthers: () => void
}

export function CloseMultipleSubmenu({
  hasTabsToLeft,
  hasTabsToRight,
  onCloseToLeft,
  onCloseToRight,
  onCloseOthers
}: CloseMultipleSubmenuProps): React.JSX.Element {
  const t = useTranslate()
  const trigger = useRef<HTMLDivElement>(null)
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger ref={trigger}>
        <CopyX className="size-3.5" />
        {t('components.tab.bar.closeMultiple.label', 'Close Multiple')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent
        ref={(node) => guardSubmenuPath(trigger.current, node)}
        animation="none"
        alignOffset={-33}
        collisionPadding={4}
        onFocusOutside={(event) => {
          // Radix focuses the parent surface when the pointer leaves a sibling row.
          if (event.target === trigger.current?.closest('[role="menu"]')) {
            event.preventDefault()
          }
        }}
        className={CLOSE_MULTIPLE_SUBMENU_CLASS}
      >
        <ContextMenuItem disabled={!hasTabsToLeft} onSelect={onCloseToLeft}>
          {t('components.tab.bar.closeMultiple.left', 'Close Tabs to Left')}
        </ContextMenuItem>
        <ContextMenuItem disabled={!hasTabsToRight} onSelect={onCloseToRight}>
          {t('components.tab.bar.closeMultiple.right', 'Close Tabs to Right')}
        </ContextMenuItem>
        <ContextMenuItem disabled={!hasTabsToLeft && !hasTabsToRight} onSelect={onCloseOthers}>
          {t('components.tab.bar.closeMultiple.others', 'Close Other Tabs')}
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
