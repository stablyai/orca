import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useId, type RefObject } from 'react'
import { cn } from '@/lib/class-names'
import { NativeChatQuestionAttachButton } from './NativeChatQuestionAttachments'
import { NativeChatQuestionMark } from './NativeChatQuestionMark'
import type { NativeChatQuestionAttachments } from './use-native-chat-question-attachments'
import { stripHiddenCharactersFromEdit } from '../../../../../shared/text/prompt-hidden-characters'
import { reportNativeChatHiddenCharacters } from '../composer/controls/native-chat-hidden-characters'
import { useNativeChatHiddenCharactersNotice } from '../composer/controls/use-native-chat-composer-notice'
import { NativeChatComposerNotices } from '../composer/controls/NativeChatComposerNotices'

const LINE_BREAKS = /[\r\n\u2028\u2029]/g

/** The typed answer: the card's composer when there are no options, else the last choice row. */
// The field grows a line on focus; keep it in view when a short pane makes the dock scroll.
function revealGrownField(event: React.FocusEvent<HTMLTextAreaElement>): void {
  const field = event.currentTarget
  requestAnimationFrame(() => field.scrollIntoView?.({ block: 'nearest' }))
}

export function NativeChatQuestionAnswerField({
  step,
  asChoice,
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
  /** Set when the question has options: the field is a choice row with their mark. */
  asChoice?: { multi: boolean }
  multiline: boolean
  value: string
  /** The typed text is the chosen answer: a choice row shows picked. */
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
          'flex shrink-0 gap-2.5',
          asChoice
            ? cn(
                'mx-1.5 mt-0.5 rounded-lg px-2 py-1.5 outline-offset-1 outline-foreground/45 transition-colors has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-solid',
                chosen ? 'bg-accent' : 'hover:bg-foreground/5'
              )
            : // The composer's own field: a rule under the question, then plain text.
              'mx-1.5 mt-2.5 border-t border-chat-composer-border px-2 pt-2.5',
          multiline || !asChoice ? 'items-start' : 'items-center'
        )}
      >
        {asChoice ? (
          // h-5 matches one text line, so the mark stays on the first line as the field grows.
          <span className="flex h-5 shrink-0 items-center">
            <NativeChatQuestionMark multi={asChoice.multi} checked={chosen} />
          </span>
        ) : null}
        {/* Deliver free text verbatim as a tool result; composer slash commands and autocomplete do not apply. */}
        {multiline ? (
          <ImeTextarea
            ref={inputRef}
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
            className="scrollbar-sleek max-h-[12lh] min-h-16 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent [field-sizing:content] text-sm text-chat-foreground-strong outline-none placeholder:text-chat-foreground-faint disabled:cursor-default disabled:opacity-50"
          />
        ) : (
          <ImeTextarea
            ref={inputRef}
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
              'scrollbar-sleek max-h-[6lh] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-sm outline-none [field-sizing:content] placeholder:text-chat-foreground-faint disabled:cursor-default disabled:opacity-50',
              // As the composer it keeps the composer's two-line floor; a choice row grows a line on focus.
              asChoice ? 'min-h-[1lh] focus:min-h-[2lh]' : 'min-h-[2lh]',
              chosen || !value ? 'text-chat-foreground-strong' : 'text-muted-foreground'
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
      </div>
      <NativeChatComposerNotices notices={notice ? [notice] : []} className="mx-3.5 mt-2" />
    </>
  )
}
