import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { INACTIVE_TAB_CLOSE_BUTTON_CLASSES } from '../strip/drop-indicator'
import { TabCloseGlyph } from '../strip/TabCloseGlyph'

export function SortableTabCloseButton({
  tabTitle,
  isActive,
  isPinned,
  tabIndex,
  onClose
}: {
  tabTitle: string
  isActive: boolean
  isPinned: boolean
  tabIndex: number
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      tabIndex={tabIndex}
      className={cn(
        'relative z-10 flex items-center justify-center w-4 h-4 rounded-sm shrink-0',
        // A pinned tab's pin stays visible at rest, active or not.
        isActive || isPinned
          ? 'text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:text-foreground focus-visible:bg-muted'
          : INACTIVE_TAB_CLOSE_BUTTON_CLASSES
      )}
      // Why: stable accessible name lets E2E drive the real close path instead of calling the store.
      aria-label={t('auto.components.tab.bar.SortableTab.6df69d9388', 'Close tab {{value0}}', {
        value0: tabTitle
      })}
      type="button"
      data-tab-close-button="true"
      {...keepFocusPressProps}
      onPointerDown={(e) => {
        if (e.button === 0) {
          e.stopPropagation()
        }
      }}
      onMouseDown={(e) => {
        keepFocusPressProps.onMouseDown(e)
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
      <TabCloseGlyph isPinned={isPinned} />
    </button>
  )
}
