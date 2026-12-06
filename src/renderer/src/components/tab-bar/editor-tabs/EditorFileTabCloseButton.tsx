import { X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { INACTIVE_TAB_CLOSE_BUTTON_CLASSES } from '../strip/drop-indicator'

export function EditorFileTabCloseButton({
  fileIsDirty,
  showsSelectionChrome,
  onClose
}: {
  fileIsDirty: boolean
  showsSelectionChrome: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      className={`flex items-center justify-center w-4 h-4 rounded-sm ${
        // Only the active tab shows a close button (a dirty one on hover, over its dot).
        !showsSelectionChrome
          ? INACTIVE_TAB_CLOSE_BUTTON_CLASSES
          : fileIsDirty
            ? 'hidden group-hover:flex group-focus-within:flex text-muted-foreground hover:text-foreground hover:bg-muted'
            : 'text-muted-foreground hover:text-foreground hover:bg-muted'
      }`}
      type="button"
      // Share the real close affordance with simulator tabs so E2E exercises their actual button.
      data-tab-close-button="true"
      aria-label={t('auto.components.tab.bar.EditorFileTabCloseButton.4655cf570e', 'Close tab')}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onClose()
      }}
    >
      <X className="w-3 h-3" />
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
        // Gives way to the close button where it shows: the active tab's on hover/focus, an inactive tab's on keyboard
        // focus. Pinned tabs have none, so their dot stays.
        <span
          className={`absolute size-1.5 rounded-full bg-foreground/60${
            isPinned
              ? ''
              : showsSelectionChrome
                ? ' group-hover:hidden group-focus-within:hidden'
                : ' group-has-[[data-tab-close-button]:focus-visible]:hidden'
          }`}
        />
      )}
      {!isPinned && (
        <EditorFileTabCloseButton
          fileIsDirty={isDirty}
          showsSelectionChrome={showsSelectionChrome}
          onClose={onClose}
        />
      )}
    </div>
  )
}
