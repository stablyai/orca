import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'

/** A clickable Tab key right after the editor's suggestion placeholder.
 *  An invisible copy of the text lays out exactly as the placeholder does, so the key lands where it ends;
 *  the `group/suggestion` wrapper shows it only while that placeholder is showing. */
export function NativeChatPromptSuggestionBadge({
  suggestion,
  onAccept,
  compactInline = false
}: {
  suggestion: string
  onAccept: () => void
  compactInline?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      dir="auto"
      className={
        compactInline
          ? 'pointer-events-none absolute inset-x-2 inset-y-1.5 hidden max-w-full items-center overflow-hidden text-sm group-has-[p.is-editor-empty:only-child]/suggestion:flex'
          : 'pointer-events-none absolute inset-x-2 inset-y-1 hidden overflow-hidden text-sm whitespace-break-spaces break-words group-has-[p.is-editor-empty:only-child]/suggestion:block'
      }
    >
      <span className={compactInline ? 'invisible min-w-0 truncate' : 'invisible'}>
        {suggestion}
      </span>
      <button
        type="button"
        // Tab already accepts from the keyboard; the button is for pointer and touch.
        tabIndex={-1}
        aria-label={t('components.native-chat.promptSuggestion.accept', 'Accept suggestion')}
        title={t('components.native-chat.promptSuggestion.accept', 'Accept suggestion')}
        className={
          compactInline
            ? 'pointer-events-auto ms-1.5 inline-flex shrink-0 cursor-pointer align-middle opacity-80 hover:opacity-100'
            : 'pointer-events-auto ms-1.5 inline-flex cursor-pointer align-middle opacity-80 hover:opacity-100'
        }
        onMouseDown={(event) => event.preventDefault()}
        onClick={onAccept}
      >
        <ShortcutKeyCombo keys={['Tab']} size="compact" />
      </button>
    </div>
  )
}
