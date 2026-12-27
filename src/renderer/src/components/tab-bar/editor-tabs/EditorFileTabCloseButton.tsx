import { useTranslate } from '@/i18n/use-translate'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { INACTIVE_TAB_CLOSE_BUTTON_CLASSES } from '../strip/drop-indicator'
import { TabCloseGlyph } from '../strip/TabCloseGlyph'

export function EditorFileTabCloseButton({
  fileIsDirty,
  isPinned,
  showsSelectionChrome,
  onClose
}: {
  fileIsDirty: boolean
  isPinned: boolean
  showsSelectionChrome: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      className={`flex items-center justify-center w-4 h-4 rounded-sm ${
        // Active or pinned clean tabs keep the button visible; others, and dirty tabs, reveal it on hover/focus.
        (showsSelectionChrome || isPinned) && !fileIsDirty
          ? 'text-muted-foreground hover:text-foreground hover:bg-muted'
          : INACTIVE_TAB_CLOSE_BUTTON_CLASSES
      }`}
      type="button"
      // Share the real close affordance with simulator tabs so E2E exercises their actual button.
      data-tab-close-button="true"
      aria-label={t('auto.components.tab.bar.EditorFileTabCloseButton.4655cf570e', 'Close tab')}
      {...keepFocusPressProps}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onClose()
      }}
    >
      <TabCloseGlyph isPinned={isPinned} />
    </button>
  )
}

/** The dirty dot and close button share one slot so autosave cannot change tab width. */
export function EditorFileTabStatusSlot({
  isDirty,
  isPinned,
  showsSelectionChrome,
  onClose
}: {
  isDirty: boolean
  isPinned: boolean
  showsSelectionChrome: boolean
  onClose: () => void
}): React.JSX.Element {
  return (
    <div className="relative flex items-center justify-center w-4 h-4 shrink-0">
      {isDirty && (
        // Gives way to the close button on hover or keyboard focus.
        <span className="absolute size-1.5 rounded-full bg-foreground/60 group-hover:hidden group-has-[[data-tab-close-button]:focus-visible]:hidden" />
      )}
      <EditorFileTabCloseButton
        fileIsDirty={isDirty}
        isPinned={isPinned}
        showsSelectionChrome={showsSelectionChrome}
        onClose={onClose}
      />
    </div>
  )
}

/** A collapsed tab has no status slot, so unsaved edits or a missing file show on its icon. */
export function CollapsedFileBadge({
  isDirty,
  isMissing
}: {
  isDirty: boolean
  isMissing: boolean
}): React.JSX.Element | null {
  if (!isDirty && !isMissing) {
    return null
  }
  return (
    <span className="flex -space-x-0.5">
      {isDirty && <span className="size-1.5 rounded-full bg-foreground/60" />}
      {isMissing && <span className="size-1.5 rounded-full bg-destructive" />}
    </span>
  )
}
