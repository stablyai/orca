import { useRef } from 'react'
import { hasTextSelectionInside } from '@/lib/dom/text-selection-containment'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  ANSWER_OPTION_PICKED,
  ANSWER_OPTION_SUGGESTED,
  NativeChatAnswerOptionBadge
} from './NativeChatAnswerOptionBadge'
import { NativeChatQuestionText } from './NativeChatQuestionText'
import { nativeChatQuestionOptionLabel } from '../../../../../shared/native-chat/input/questions/native-chat-question-option-label'
import { detectMarkdownTextDirection } from '@/components/comment-markdown/markdown-text-direction'

const TEXT_DRAG_THRESHOLD_PX = 4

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
  onEnter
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
}): React.JSX.Element {
  const t = useTranslate()
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null)
  const { shown, recommended } = nativeChatQuestionOptionLabel(label)
  return (
    // One root whether or not the preview shows, so selecting never remounts the focused row.
    <div
      className={cn(
        'rounded-md border text-foreground shadow-xs transition-colors has-[>button:focus-visible]:ring-2 has-[>button:focus-visible]:ring-ring has-[>button:focus-visible]:ring-inset',
        selected
          ? ANSWER_OPTION_PICKED
          : 'border-question-option-border has-[>button:hover:not(:disabled)]:border-foreground/30 has-[>button:hover:not(:disabled)]:bg-foreground/4'
      )}
    >
      <button
        type="button"
        disabled={disabled}
        onPointerDown={(event) => {
          pointerDownRef.current = { x: event.clientX, y: event.clientY }
        }}
        onClick={(event) => {
          // Releasing a text drag also clicks; keyboard clicks have detail 0.
          const start = pointerDownRef.current
          const dragged =
            event.detail > 0 &&
            start !== null &&
            Math.hypot(event.clientX - start.x, event.clientY - start.y) > TEXT_DRAG_THRESHOLD_PX
          if (dragged && hasTextSelectionInside(event.currentTarget)) {
            return
          }
          onSelect()
        }}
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
        className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-start focus-visible:outline-none disabled:pointer-events-none"
      >
        <NativeChatAnswerOptionBadge label={badge} multiSelect={multiSelect} selected={selected} />
        <span className="min-w-0 flex-1 select-text">
          <span
            dir={detectMarkdownTextDirection(shown)}
            className="block break-words text-sm font-medium"
          >
            {recommended ? <span className="sr-only">{label}</span> : null}
            <span aria-hidden={recommended || undefined}>{shown}</span>
            {recommended ? (
              <>
                {' '}
                <span
                  aria-hidden
                  data-native-chat-question-recommended
                  className={ANSWER_OPTION_SUGGESTED}
                >
                  {t('components.native-chat.question.recommended', 'Recommended')}
                </span>
              </>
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
      </button>
      {/* Indented to the label column (padding + indicator + gap). */}
      {preview && selected ? (
        <div
          ref={revealPreview}
          className="mr-2.5 mb-2.5 ml-10 max-h-56 overflow-auto rounded-md bg-chat-code-surface px-2.5 py-2 text-chat-foreground scrollbar-sleek"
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
