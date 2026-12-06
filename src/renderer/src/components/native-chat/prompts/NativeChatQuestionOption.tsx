import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatQuestionKeyHint, NativeChatQuestionMark } from './NativeChatQuestionMark'
import { nativeChatQuestionOptionLabel } from '../../../../../shared/native-chat/input/questions/native-chat-question-option-label'

// Stable, so it runs when the preview opens rather than on every render; the option list is height-capped.
function revealPreview(element: HTMLPreElement | null): void {
  element?.scrollIntoView?.({ block: 'nearest' })
}

export function NativeChatQuestionOption({
  badge,
  multi,
  label,
  description,
  preview,
  selected,
  disabled,
  onSelect,
  onEnter
}: {
  badge: string
  /** Multi-select draws a checkbox; single-select a radio. */
  multi: boolean
  label: string
  description?: string
  /** Shown under the row while it is selected, as the agent wrote it. */
  preview?: string
  selected: boolean
  disabled: boolean
  onSelect: () => void
  /** Enter on the row: the card picks it, or confirms when it is the chosen single-select row. */
  onEnter: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { shown, recommended } = nativeChatQuestionOptionLabel(label)
  return (
    // The tile wraps the row and its preview, so the preview reads as part of the picked option.
    // One root whether or not the preview shows, so selecting never remounts the focused row.
    // Focus is an outline outside the row and picked is a tint with a filled mark, so a focused row never reads as picked.
    <div
      className={cn(
        'rounded-lg outline-offset-1 outline-foreground/45 transition-colors has-[>button:focus-visible]:outline-2 has-[>button:focus-visible]:outline-solid',
        selected
          ? 'bg-accent text-accent-foreground'
          : 'text-foreground has-[>button:hover]:bg-foreground/5'
      )}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={onSelect}
        // On the row, not the card's key hook, so Enter works when the card did not take focus;
        // preventDefault stops the native Enter click from toggling the row instead.
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) {
            return
          }
          event.preventDefault()
          if (
            !event.repeat &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.shiftKey
          ) {
            onEnter()
          }
        }}
        aria-pressed={selected}
        // The key hint is hidden from the name, so the digit is announced as a shortcut instead.
        aria-keyshortcuts={badge}
        className="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left focus-visible:outline-none disabled:pointer-events-none"
      >
        {/* h-5 matches the label's line box, so the mark and key stay on its first line. */}
        <span className="flex h-5 shrink-0 items-center">
          <NativeChatQuestionMark multi={multi} checked={selected} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-words text-sm font-medium">
            {recommended ? <span className="sr-only">{label}</span> : null}
            <span aria-hidden={recommended || undefined}>{shown}</span>
            {recommended ? (
              <span
                aria-hidden
                data-native-chat-question-recommended
                className="ml-1.5 inline-block rounded-full bg-status-success/16 px-1.5 align-[1px] text-2xs leading-4 font-semibold whitespace-nowrap text-status-success"
              >
                {t('components.native-chat.question.recommended', 'Recommended')}
              </span>
            ) : null}
          </span>
          {description ? (
            <span className="mt-px block whitespace-pre-wrap break-words text-[length:calc(var(--text-sm)*13/14)] leading-snug text-muted-foreground">
              {description}
            </span>
          ) : null}
        </span>
        <span className="flex h-5 shrink-0 items-center">
          <NativeChatQuestionKeyHint keyLabel={badge} />
        </span>
      </button>
      {/* Indented to the label column (padding + mark + gap) and pulled up against the description. */}
      {preview && selected ? (
        <pre
          ref={revealPreview}
          className="mt-0.5 mr-2 mb-2 ml-[calc(var(--spacing)*8.5)] max-h-56 overflow-auto whitespace-pre rounded-md bg-chat-code-surface px-2.5 py-2 font-mono text-chat-code leading-snug text-chat-foreground scrollbar-sleek"
        >
          {preview}
        </pre>
      ) : null}
    </div>
  )
}
