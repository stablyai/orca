import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'

/** A clickable Tab key right after the editor's suggestion placeholder.
 *  An invisible copy of the text lays out exactly as the placeholder does, so the key lands where it ends;
 *  the `group/suggestion` wrapper shows it only while that placeholder is showing. */
export function NativeChatPromptSuggestionBadge({
  suggestion,
  onAccept
}: {
  suggestion: string
  onAccept: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="pointer-events-none absolute inset-0 hidden px-2 py-1 text-sm whitespace-pre-wrap break-words group-has-[p.is-editor-empty:only-child]/suggestion:block">
      <span className="invisible">{suggestion}</span>
      <button
        type="button"
        // Tab already accepts from the keyboard; the button is for pointer and touch.
        tabIndex={-1}
        aria-label={t('components.native-chat.promptSuggestion.accept', 'Accept suggestion')}
        title={t('components.native-chat.promptSuggestion.accept', 'Accept suggestion')}
        className="pointer-events-auto ml-1.5 inline-flex cursor-pointer align-middle opacity-80 hover:opacity-100"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onAccept}
      >
        <ShortcutKeyCombo keys={['Tab']} size="compact" />
      </button>
    </div>
  )
}
