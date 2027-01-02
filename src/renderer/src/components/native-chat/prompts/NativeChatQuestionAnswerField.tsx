import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useId, useRef, type RefObject } from 'react'
import { Pencil } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  nativeChatEnterAction,
  nativeChatSendShortcut
} from '../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { NativeChatQuestionAttachButton } from './NativeChatQuestionAttachments'
import type { NativeChatQuestionAttachments } from './use-native-chat-question-attachments'
import { stripHiddenCharactersFromEdit } from '../../../../../shared/text/prompt-hidden-characters'
import { reportNativeChatHiddenCharacters } from '../composer/controls/native-chat-hidden-characters'
import { useNativeChatHiddenCharactersNotice } from '../composer/controls/use-native-chat-composer-notice'
import { NativeChatComposerNotices } from '../composer/controls/NativeChatComposerNotices'
import { NativeChatDictationButton } from '../composer/controls/NativeChatDictationButton'
import { useBotItemOtherDictation } from '../../bots/items/questions/use-bot-item-other-dictation'

const LINE_BREAKS = /[\r\n\u2028\u2029]/g

function cleanTranscript(transcript: string, scopeKey: string, singleLine: boolean): string {
  const { text, removed } = stripHiddenCharactersFromEdit('', transcript)
  reportNativeChatHiddenCharacters(scopeKey, removed)
  return singleLine ? text.replace(LINE_BREAKS, ' ') : text
}

function AnswerMic({
  dictation,
  disabled,
  besideAttach
}: {
  dictation: ReturnType<typeof useBotItemOtherDictation>['dictation']
  disabled: boolean
  besideAttach: boolean
}): React.JSX.Element {
  return (
    <span className={cn('shrink-0', besideAttach && '-ml-2')}>
      <NativeChatDictationButton
        compact
        disabled={disabled}
        isDictating={dictation.isDictating}
        isHoldMode={dictation.isDictationHoldMode}
        onToggle={dictation.toggleDictation}
        onHoldStart={dictation.startHoldDictation}
        onHoldEnd={dictation.stopHoldDictation}
      />
    </span>
  )
}

/** The typed answer row; a pencil in the number column marks it, and single-question cards put Skip/Submit at its right end. */
export function NativeChatQuestionAnswerField({
  step,
  multiline,
  singleLine,
  compact,
  inline = false,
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
  /** The agent declared a one-line input, such as a number or date. */
  singleLine: boolean
  /** No options above: no marker, and the text sits on the card's question edge. */
  compact: boolean
  /** Single-question compact layout: sits in the pinned footer beside Skip/Submit. */
  inline?: boolean
  value: string
  /** The typed text is the chosen answer. */
  chosen: boolean
  disabled: boolean
  /** The card has no options, so opening it focuses this field. */
  takesFocus: boolean
  placeholder: string
  inputRef: RefObject<HTMLTextAreaElement | null>
  onChange: (value: string) => void
  onPointerChoose: () => void
  onEnter: () => void
  attach?: NativeChatQuestionAttachments
  /** A pick's delayed advance must not send before the chosen files or spoken words arrive. */
  onAttachStart?: () => void
}): React.JSX.Element {
  const scopeKey = `${useId()}:${step}`
  const sendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const notice = useNativeChatHiddenCharactersNotice(scopeKey, value)
  const rowRef = useRef<HTMLDivElement>(null)
  const { dictation, showButton, recordSelection } = useBotItemOtherDictation({
    rowRef,
    fieldRef: inputRef,
    value,
    onChange,
    active: !disabled,
    answerCard: '[data-native-chat-question-card]',
    step,
    onStart: onAttachStart,
    clean: (transcript) => cleanTranscript(transcript, scopeKey, singleLine)
  })
  // Pasted or dropped text loses hidden characters as the composer's does; a declared
  // one-line field turns line breaks into spaces. Edits in place so a mid-draft paste keeps the caret.
  const take = (field: HTMLTextAreaElement): void => {
    const raw = field.value
    const { text, removed } = stripHiddenCharactersFromEdit(value, raw)
    reportNativeChatHiddenCharacters(scopeKey, removed)
    const next = singleLine ? text.replace(LINE_BREAKS, ' ') : text
    if (next !== raw) {
      const caret = Math.max(0, field.selectionEnd - (raw.length - next.length))
      field.value = next
      field.setSelectionRange(caret, caret)
    }
    recordSelection(field, next)
    onChange(next)
  }
  const holdsWords = chosen && value.trim() !== ''
  const pinnedCap = inline ? 'max-h-36 overflow-y-auto scrollbar-sleek' : 'overflow-y-hidden'
  const compactField = compact && !inline
  const placeholderTone = compactField
    ? 'placeholder:text-question-answer-placeholder'
    : 'placeholder:text-muted-foreground'
  return (
    <>
      <div
        ref={rowRef}
        onPointerDown={(e) => {
          const field =
            e.button === 0 && !disabled ? e.currentTarget.querySelector('textarea') : null
          if (
            !field ||
            e.target === field ||
            (e.target instanceof Element && e.target.closest('button'))
          ) {
            return
          }
          e.preventDefault()
          if (document.activeElement !== field) {
            field.focus({ preventScroll: true })
            field.setSelectionRange(field.value.length, field.value.length)
          }
          onPointerChoose()
        }}
        className={cn(
          'flex items-start gap-3 rounded-md transition-colors has-[textarea:focus-visible]:ring-ring has-[textarea:focus-visible]:ring-inset',
          compactField
            ? 'mx-5 mt-1 shrink-0 border border-question-answer-border bg-question-answer-surface px-2.5 py-1.75 hover:border-foreground/24 hover:bg-foreground/6 has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:bg-transparent has-[textarea:focus-visible]:ring-1'
            : cn(
                'px-2 hover:bg-foreground/5 has-[textarea:focus-visible]:ring-2',
                inline ? 'min-w-[min(11rem,100%)] flex-1 py-1.5' : 'mx-3 mt-1.5 shrink-0 py-1.75'
              )
        )}
      >
        {compact ? null : (
          <Pencil
            aria-hidden="true"
            data-native-chat-question-pencil
            className="mx-0.5 mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
        )}
        {/* Deliver free text verbatim as a tool result; composer slash commands and autocomplete do not apply. */}
        {multiline ? (
          <ImeTextarea
            ref={inputRef}
            dir="auto"
            data-native-chat-answer-field
            data-native-chat-dock-content
            data-native-chat-prompt-card-focus-target={takesFocus || undefined}
            data-native-chat-prompt-card-words={holdsWords || undefined}
            disabled={disabled}
            value={value}
            onChange={(e) => take(e.target)}
            onSelect={(e) => recordSelection(e.currentTarget)}
            onClick={onPointerChoose}
            onPaste={attach?.paste}
            onKeyDown={(e) => {
              const mod = isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
              if (e.key === 'Enter' && mod && !e.altKey && !e.shiftKey) {
                e.preventDefault()
                if (!e.repeat) {
                  onEnter()
                }
              }
            }}
            placeholder={placeholder}
            className={cn(
              'min-h-16 min-w-0 flex-1 resize-none bg-transparent [field-sizing:content] text-sm text-foreground outline-none disabled:cursor-default disabled:opacity-50',
              placeholderTone,
              pinnedCap
            )}
          />
        ) : (
          <ImeTextarea
            ref={inputRef}
            dir="auto"
            rows={1}
            data-native-chat-answer-field
            data-native-chat-dock-content
            data-native-chat-prompt-card-focus-target={takesFocus || undefined}
            data-native-chat-prompt-card-words={holdsWords || undefined}
            disabled={disabled}
            value={value}
            onChange={(e) => take(e.target)}
            onSelect={(e) => recordSelection(e.currentTarget)}
            // Select typed text on click; tabbing toward Submit must not replace a picked option.
            onClick={onPointerChoose}
            onPaste={attach?.paste}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') {
                return
              }
              // Plain Enter submits here whatever the send shortcut is.
              const addsLine =
                !singleLine &&
                (e.shiftKey || e.altKey) &&
                nativeChatEnterAction(e, sendShortcut, isMacPlatform()) === 'newline'
              if (addsLine && !e.altKey) {
                return
              }
              e.preventDefault()
              if (addsLine) {
                // A text area does not break the line on Alt+Enter on every platform.
                e.currentTarget.ownerDocument.execCommand('insertText', false, '\n')
                return
              }
              // A held Enter would answer each following no-option step in turn.
              if (!e.repeat) {
                onEnter()
              }
            }}
            placeholder={placeholder}
            className={cn(
              'min-h-[1lh] min-w-0 flex-1 resize-none bg-transparent text-sm outline-none [field-sizing:content] disabled:cursor-default disabled:opacity-50',
              placeholderTone,
              pinnedCap,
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
        {showButton ? (
          <AnswerMic dictation={dictation} disabled={disabled} besideAttach={Boolean(attach)} />
        ) : null}
      </div>
      <NativeChatComposerNotices
        notices={notice ? [notice] : []}
        className={cn('mt-2', inline ? 'order-last mx-2 basis-full' : 'mx-5')}
      />
    </>
  )
}
