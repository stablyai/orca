import { useId } from 'react'
import { Check, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatQuestionText } from './NativeChatQuestionText'
import { nativeChatQuestionOptionLabel } from '../../../../../shared/native-chat/input/questions/native-chat-question-option-label'
import { detectMarkdownTextDirection } from '@/components/comment-markdown/markdown-text-direction'

// Stable, so it runs when the preview opens rather than on every render; the option list is height-capped.
function revealPreview(element: HTMLDivElement | null): void {
  element?.scrollIntoView?.({ block: 'nearest' })
}

export function NativeChatQuestionOption({
  badge,
  multiSelect,
  label,
  description,
  preview,
  selected,
  disabled,
  onSelect,
  onEnter,
  onAddNote
}: {
  badge?: string
  multiSelect: boolean
  label: string
  description?: string
  /** Markdown shown under the row while it is selected. */
  preview?: string
  selected: boolean
  disabled: boolean
  onSelect: () => void
  /** Enter on the row: the card picks it, or confirms when it is the chosen single-select row. */
  onEnter: () => void
  /** Picks the row without sending it, to write beside it; its button sits at the row's end. */
  onAddNote?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const { shown, recommended } = nativeChatQuestionOptionLabel(label)
  const addNoteLabel = t('components.native-chat.question.addNote', 'Add a note')
  return (
    // One root whether or not the preview shows, so selecting never remounts the focused row.
    <div
      className={cn(
        '@container relative rounded-lg text-foreground transition-colors has-[>button[aria-pressed]:focus-visible]:ring-2 has-[>button[aria-pressed]:focus-visible]:ring-ring has-[>button[aria-pressed]:focus-visible]:ring-inset',
        selected ? 'bg-foreground/8' : 'has-[>button:hover:not(:disabled)]:bg-foreground/5'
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
        data-native-chat-question-option
        aria-pressed={selected}
        className={cn(
          'flex w-full items-start gap-2.5 rounded-lg px-2 py-1.75 text-start focus-visible:outline-none disabled:pointer-events-none',
          onAddNote && '@min-[12rem]:pe-10'
        )}
      >
        <span
          aria-hidden="true"
          data-native-chat-question-indicator={multiSelect ? 'checkbox' : 'radio'}
          className={cn(
            'mt-0.5 flex size-4 shrink-0 items-center justify-center border transition-colors',
            multiSelect ? 'rounded-[4px]' : 'rounded-full',
            selected
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-muted-foreground'
          )}
        >
          {selected ? (
            multiSelect ? (
              <Check className="size-3" strokeWidth={3} />
            ) : (
              <span className="size-1.5 rounded-full bg-primary-foreground" />
            )
          ) : null}
        </span>
        <span className="min-w-0 flex-1">
          <span
            id={labelId}
            dir={detectMarkdownTextDirection(shown)}
            className="block break-words text-sm font-normal"
          >
            {recommended ? <span className="sr-only">{label}</span> : null}
            <span aria-hidden={recommended || undefined}>{shown}</span>
            {recommended ? (
              <span
                aria-hidden
                data-native-chat-question-recommended
                className="ms-1.5 inline-block rounded-full bg-status-success/16 px-1.5 align-[1px] text-2xs leading-4 font-semibold whitespace-nowrap text-status-success"
              >
                {t('components.native-chat.question.recommended', 'Recommended')}
              </span>
            ) : null}
          </span>
          {description ? (
            <span
              dir={detectMarkdownTextDirection(description)}
              className="mt-0.5 block whitespace-pre-wrap break-words text-xs leading-snug text-muted-foreground"
            >
              {description}
            </span>
          ) : null}
        </span>
        {badge ? (
          <span
            aria-hidden="true"
            data-native-chat-question-key={badge}
            className="mt-0.5 w-4 shrink-0 text-center text-xs leading-4 text-muted-foreground tabular-nums"
          >
            {badge}
          </span>
        ) : null}
      </button>
      {onAddNote ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="muted-field-icon"
              size="icon-xs"
              aria-label={addNoteLabel}
              // Every row's button has one name, so the row's words tell them apart.
              aria-describedby={labelId}
              disabled={disabled}
              onClick={onAddNote}
              // Its own line on a row too narrow to give up a column beside the text.
              className="me-2 mb-1.5 ms-auto flex @min-[12rem]:absolute @min-[12rem]:end-2 @min-[12rem]:top-1.25 @min-[12rem]:m-0"
            >
              <Plus />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {addNoteLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {/* Indented to the label column (padding + indicator + gap). */}
      {preview && selected ? (
        <div
          ref={revealPreview}
          className="-mt-1 mr-2 mb-2 ml-8.5 max-h-56 overflow-auto rounded-md bg-chat-code-surface px-2.5 py-2 text-chat-foreground scrollbar-sleek"
        >
          {/* Agents also send unfenced ASCII mockups: paragraphs keep their spaces and line breaks,
              and the newline already breaks the line, so the pipeline's <br> is dropped. */}
          <NativeChatQuestionText
            content={preview}
            className="font-mono text-chat-code leading-snug [&_p]:whitespace-pre-wrap [&_p_br]:hidden"
          />
        </div>
      ) : null}
    </div>
  )
}
