import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useId, useRef, type RefObject } from 'react'
import { Check, Pencil } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { NativeChatQuestionAttachButton } from './NativeChatQuestionAttachments'
import type { NativeChatQuestionAttachments } from './use-native-chat-question-attachments'
import { stripHiddenCharactersFromEdit } from '../../../../../shared/text/prompt-hidden-characters'
import { reportNativeChatHiddenCharacters } from '../composer/controls/native-chat-hidden-characters'
import { useNativeChatHiddenCharactersNotice } from '../composer/controls/use-native-chat-composer-notice'
import { NativeChatComposerNotices } from '../composer/controls/NativeChatComposerNotices'
import { NativeChatDictationButton } from '../composer/controls/NativeChatDictationButton'
import { useBotItemOtherDictation } from '../../bots/items/use-bot-item-other-dictation'

const LINE_BREAKS = /[\r\n\u2028\u2029]/g

/** The typed answer, filled like the option tiles; focus never changes its height, so the card holds still. */
export function NativeChatQuestionAnswerField({
  step,
  multiline,
  compact,
  value,
  chosen,
  disabled,
  takesFocus,
  placeholder,
  inputRef,
  onChange,
  onPointerChoose,
  onEnter,
  attach,
  onAttachStart
}: {
  /** The card's question index: each question's answer has its own hidden-character notice. */
  step: number
  multiline: boolean
  /** No options above: no marker, and the text sits on the card's question edge. */
  compact: boolean
  value: string
  /** The typed text is the chosen answer: the marker turns into the picked check. */
  chosen: boolean
  disabled: boolean
  /** The card has no options, so opening it focuses this field. */
  takesFocus: boolean
  placeholder: string
  inputRef?: RefObject<HTMLTextAreaElement | null>
  onChange: (value: string) => void
  onPointerChoose: () => void
  onEnter: () => void
  attach?: NativeChatQuestionAttachments
  /** A pick's delayed advance must not send before the chosen files arrive. */
  onAttachStart?: () => void
}): React.JSX.Element {
  const scopeKey = `${useId()}:${step}`
  const notice = useNativeChatHiddenCharactersNotice(scopeKey, value)
  const rowRef = useRef<HTMLDivElement>(null)
  const ownFieldRef = useRef<HTMLTextAreaElement>(null)
  const fieldRef = inputRef ?? ownFieldRef
  const {
    dictation,
    showButton: showDictation,
    recordSelection
  } = useBotItemOtherDictation({ rowRef, fieldRef, value, onChange, active: !disabled })
  // Pasted or dropped text loses hidden characters as the composer's does; Enter submits, so a
  // one-line field turns line breaks into spaces. Edits in place so a mid-draft paste keeps the caret.
  const take = (field: HTMLTextAreaElement, oneLine: boolean): void => {
    const raw = field.value
    const { text, removed } = stripHiddenCharactersFromEdit(value, raw)
    reportNativeChatHiddenCharacters(scopeKey, removed)
    const next = oneLine ? text.replace(LINE_BREAKS, ' ') : text
    if (next !== raw) {
      const caret = Math.max(0, field.selectionEnd - (raw.length - next.length))
      field.value = next
      field.setSelectionRange(caret, caret)
    }
    recordSelection(field, next)
    onChange(next)
  }
  return (
    <>
      <div
        ref={rowRef}
        className={cn(
          // Sized like an option row; under the options, mt-0.5 plus their pb-1 matches their 6px gap.
          // The ring is inset: the card body's fade mask clips anything drawn outside it.
          'mt-2 flex shrink-0 gap-2.5 rounded-[10px] bg-foreground/5 py-2.5 -outline-offset-[1.5px] [.native-chat-question-card-options+&]:mt-0.5 outline-foreground/45 has-[textarea:focus-visible]:outline-[1.5px] has-[textarea:focus-visible]:outline-solid',
          compact ? 'mx-1.5 px-2' : 'mx-3.5 px-3',
          multiline ? 'items-start' : 'items-center'
        )}
      >
        {compact ? null : (
          <span
            aria-hidden
            className={cn(
              'flex size-5.5 shrink-0 items-center justify-center rounded-md',
              chosen ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'
            )}
          >
            {chosen ? (
              <Check className="size-3.5" strokeWidth={3} />
            ) : (
              <Pencil className="size-3.5" />
            )}
          </span>
        )}
        {/* Deliver free text verbatim as a tool result; composer slash commands and autocomplete do not apply. */}
        {multiline ? (
          <ImeTextarea
            ref={fieldRef}
            onSelect={(e) => recordSelection(e.currentTarget)}
            dir="auto"
            data-native-chat-answer-field
            data-native-chat-dock-content
            data-native-chat-prompt-card-focus-target={takesFocus || undefined}
            disabled={disabled}
            value={value}
            onChange={(e) => take(e.target, false)}
            onClick={onPointerChoose}
            onPaste={attach?.paste}
            placeholder={placeholder}
            className="scrollbar-sleek max-h-[12lh] min-h-16 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent [field-sizing:content] text-sm text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-default disabled:opacity-50"
          />
        ) : (
          <ImeTextarea
            ref={fieldRef}
            onSelect={(e) => recordSelection(e.currentTarget)}
            dir="auto"
            rows={1}
            data-native-chat-answer-field
            data-native-chat-dock-content
            data-native-chat-prompt-card-focus-target={takesFocus || undefined}
            disabled={disabled}
            value={value}
            onChange={(e) => take(e.target, true)}
            // Select typed text on click; tabbing toward Submit must not replace a picked option.
            onClick={onPointerChoose}
            onPaste={attach?.paste}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                // A held Enter would answer each following no-option step in turn.
                if (!e.repeat) {
                  onEnter()
                }
              }
            }}
            placeholder={placeholder}
            className={cn(
              'scrollbar-sleek max-h-[6lh] min-h-[1lh] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-sm outline-none [field-sizing:content] placeholder:text-muted-foreground disabled:cursor-default disabled:opacity-50',
              chosen || !value ? 'text-foreground' : 'text-muted-foreground'
            )}
          />
        )}
        {showDictation ? (
          // Negative margin keeps the row as tall as the text, so turning dictation on never moves the card.
          <span className="-my-1 flex shrink-0">
            <NativeChatDictationButton
              compact
              disabled={disabled || dictation.dictationDisabled}
              isDictating={dictation.isDictating}
              isHoldMode={dictation.isDictationHoldMode}
              onToggle={dictation.toggleDictation}
              onHoldStart={dictation.startHoldDictation}
              onHoldEnd={dictation.stopHoldDictation}
            />
          </span>
        ) : null}
        {attach ? (
          <NativeChatQuestionAttachButton
            disabled={disabled}
            onAttach={() => {
              onAttachStart?.()
              attach.pick()
            }}
          />
        ) : null}
      </div>
      <NativeChatComposerNotices
        notices={notice ? [notice] : []}
        className={cn('mt-2', compact ? 'mx-1.5' : 'mx-3.5')}
      />
    </>
  )
}
