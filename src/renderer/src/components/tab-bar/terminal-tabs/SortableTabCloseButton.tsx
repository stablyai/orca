import { X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { KEEPS_FOCUS_ATTRIBUTE } from '@/lib/overlay-interaction/focus-keeping-press'
import { INACTIVE_TAB_CLOSE_BUTTON_CLASSES } from '../strip/drop-indicator'

export function SortableTabCloseButton({
  tabTitle,
  isActive,
  onClose
}: {
  tabTitle: string
  isActive: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      className={cn(
        'relative z-10 flex items-center justify-center w-4 h-4 rounded-sm shrink-0',
        isActive
          ? 'text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:text-foreground focus-visible:bg-muted'
          : INACTIVE_TAB_CLOSE_BUTTON_CLASSES
      )}
      // Why: stable accessible name lets E2E drive the real close path instead of calling the store.
      aria-label={t('auto.components.tab.bar.SortableTab.6df69d9388', 'Close tab {{value0}}', {
        value0: tabTitle
      })}
      type="button"
      data-tab-close-button="true"
      {...{ [KEEPS_FOCUS_ATTRIBUTE]: '' }}
      onPointerDown={(e) => {
        if (e.button === 0) {
          e.stopPropagation()
        }
      }}
      onMouseDown={(e) => {
        // Why: as keepFocusPressProps, a prevented press leaves focus in the pane the user is typing in.
        e.preventDefault()
        if (e.button === 0) {
          e.stopPropagation()
        }
      }}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
    >
      <X className="w-3 h-3" />
    </button>
  )
}
