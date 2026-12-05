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
import { useNativeChatDictation } from '../composer/editor/use-native-chat-dictation'

const LINE_BREAKS = /[\r\n\u2028\u2029]/g

/** The typed answer, filled like the option tiles; one line at rest, two while focused. */
// The field grows a line on focus; keep it in view when a short pane makes the dock scroll.
function revealGrownField(event: React.FocusEvent<HTMLTextAreaElement>): void {
  const field = event.currentTarget
  requestAnimationFrame(() => field.scrollIntoView?.({ block: 'nearest' }))
}

export function NativeChatQuestionAnswerField({
  step,
  multiline,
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
  const ownRef = useRef<HTMLTextAreaElement>(null)
  const fieldRef = inputRef ?? ownRef
  const dictation = useNativeChatDictation(fieldRef, disabled)
  // Dictating is typing here: it cancels a pending auto-advance like a click in the field. A live
  // recording keeps its mic while the card sends, and must not change the picked answer then.
  const chooseForDictation = (): void => {
    if (!disabled) {
      onPointerChoose()
    }
  }
  const notice = useNativeChatHiddenCharactersNotice(scopeKey, value)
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
    onChange(next)
  }
  return (
    <>
      <div
        className={cn(
          'mx-3.5 mt-2 flex shrink-0 gap-2.5 rounded-[10px] bg-foreground/5 px-3 py-2 outline-offset-2 outline-foreground/45 has-[textarea:focus-visible]:outline-[1.5px] has-[textarea:focus-visible]:outline-solid',
          multiline ? 'items-start' : 'items-center'
        )}
      >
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
        {/* Deliver free text verbatim as a tool result; composer slash commands and autocomplete do not apply. */}
        {multiline ? (
          <ImeTextarea
            ref={fieldRef}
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
            dir="auto"
            rows={1}
            onFocus={revealGrownField}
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
              'scrollbar-sleek max-h-[6lh] min-h-[1lh] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-sm outline-none [field-sizing:content] placeholder:text-muted-foreground focus:min-h-[2lh] disabled:cursor-default disabled:opacity-50',
              chosen || !value ? 'text-foreground' : 'text-muted-foreground'
            )}
          />
        )}
        {attach ? (
          <NativeChatQuestionAttachButton
            disabled={disabled}
            onAttach={() => {
              onAttachStart?.()
              attach.pick()
            }}
          />
        ) : null}
        <span className={cn('shrink-0', !multiline && '-my-1')}>
          <NativeChatDictationButton
            disabled={dictation.dictationDisabled}
            isDictating={dictation.isDictating}
            isHoldMode={dictation.isDictationHoldMode}
            onToggle={() => {
              chooseForDictation()
              dictation.toggleDictation()
            }}
            onHoldStart={() => {
              chooseForDictation()
              dictation.startHoldDictation()
            }}
            onHoldEnd={dictation.stopHoldDictation}
          />
        </span>
      </div>
      <NativeChatComposerNotices notices={notice ? [notice] : []} className="mx-3.5 mt-2" />
    </>
  )
}
