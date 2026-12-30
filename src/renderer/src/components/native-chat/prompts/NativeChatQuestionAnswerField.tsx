import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useCallback, useId, useRef, type RefObject } from 'react'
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
import { NativeChatMentionMenu } from '../composer/pickers/NativeChatAutocompleteMenus'
import { NativeChatRoomContext } from '../native-chat-room-context'
import { useNativeChatQuestionAnswerMentions } from './use-native-chat-question-answer-mentions'

const LINE_BREAKS = /[\r\n\u2028\u2029]/g

/** The typed answer row; a pencil in the number column marks it, and single-question cards put Skip/Submit at its right end. */
export function NativeChatQuestionAnswerField({
  step,
  multiline,
  singleLine,
  typedValue = false,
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
  /** Schema-typed inputs (numbers, dates, URLs) stay literal and skip `@` bot mentions. */
  typedValue?: boolean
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
  inputRef?: RefObject<HTMLTextAreaElement | null>
  onChange: (value: string) => void
  onPointerChoose: () => void
  onEnter: () => void
  attach?: NativeChatQuestionAttachments
  /** A pick's delayed advance must not send before the chosen files arrive. */
  onAttachStart?: () => void
}): React.JSX.Element {
  const scopeKey = `${useId()}:${step}`
  const sendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const hiddenNotice = useNativeChatHiddenCharactersNotice(scopeKey, value)
  const localInputRef = useRef<HTMLTextAreaElement | null>(null)
  const composingRef = useRef(false)
  const setTextareaRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      localInputRef.current = node
      if (inputRef) {
        inputRef.current = node
      }
    },
    [inputRef]
  )
  const mentions = useNativeChatQuestionAnswerMentions({
    step,
    value,
    disabled,
    typedValue,
    oneLine: singleLine,
    inputRef: localInputRef,
    onChange,
    onChoose: onPointerChoose
  })
  // Pasted or dropped text loses hidden characters as the composer's does; a declared
  // one-line field turns line breaks into spaces. Edits in place so a mid-draft paste keeps the caret.
  const take = (field: HTMLTextAreaElement): void => {
    const raw = field.value
    const { text, removed } = stripHiddenCharactersFromEdit(mentions.display.text, raw)
    reportNativeChatHiddenCharacters(scopeKey, removed)
    const nextShown = singleLine ? text.replace(LINE_BREAKS, ' ') : text
    const nextDraft = mentions.applyEdit(field, raw, nextShown, composingRef.current)
    onChange(nextDraft)
  }
  const pinnedCap = inline ? 'max-h-36 overflow-y-auto scrollbar-sleek' : 'overflow-y-hidden'
  const compactField = compact && !inline
  const placeholderTone = compactField
    ? 'placeholder:text-question-answer-placeholder'
    : 'placeholder:text-muted-foreground'
  const notices = [hiddenNotice, mentions.notice].filter((entry) => entry !== null)
  const activeDescendant =
    mentions.open && mentions.listed.files.length > 0
      ? `${mentions.listboxId}-option-${Math.min(mentions.activeIndex, mentions.listed.files.length - 1)}`
      : undefined
  const sharedFieldProps = {
    ref: setTextareaRef,
    dir: 'auto' as const,
    'data-native-chat-answer-field': true as const,
    'data-native-chat-dock-content': true as const,
    'data-native-chat-prompt-card-focus-target': takesFocus || undefined,
    'aria-expanded': mentions.open || undefined,
    'aria-controls': mentions.open ? mentions.listboxId : undefined,
    'aria-activedescendant': activeDescendant,
    disabled,
    value: mentions.display.text,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => take(e.target),
    onClick: onPointerChoose,
    onPaste: attach?.paste,
    onSelect: (e: React.SyntheticEvent<HTMLTextAreaElement>) =>
      mentions.syncSelection(e.currentTarget),
    onFocus: (e: React.FocusEvent<HTMLTextAreaElement>) => mentions.onFocus(e.currentTarget),
    onBlur: () => {
      composingRef.current = false
      mentions.onBlur()
    },
    onCompositionStart: () => {
      composingRef.current = true
    },
    onCompositionEnd: (e: React.CompositionEvent<HTMLTextAreaElement>) => {
      composingRef.current = false
      mentions.syncSelection(e.currentTarget)
    },
    placeholder
  }
  return (
    <>
      <div
        className={cn(
          'relative',
          compactField ? 'mx-5 mt-1 shrink-0' : inline ? 'min-w-32 flex-1' : 'mx-3 mt-1.5 shrink-0'
        )}
      >
        {mentions.open ? (
          <NativeChatRoomContext.Provider value={mentions.roomContext}>
            <NativeChatMentionMenu
              mention={mentions.listed}
              activeIndex={mentions.activeIndex}
              listboxId={mentions.listboxId}
              onChoose={mentions.chooseMention}
              onHover={mentions.hoverMention}
            />
          </NativeChatRoomContext.Provider>
        ) : null}
        <div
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
              ? 'border border-question-answer-border bg-question-answer-surface px-2.5 py-1.75 hover:border-foreground/24 hover:bg-foreground/6 has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:bg-transparent has-[textarea:focus-visible]:ring-1'
              : cn(
                  'px-2 hover:bg-foreground/5 has-[textarea:focus-visible]:ring-2',
                  inline ? 'py-1.5' : 'py-1.75'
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
          {multiline ? (
            <ImeTextarea
              {...sharedFieldProps}
              onKeyDown={(e) => {
                if (mentions.onKeyDown(e)) {
                  return
                }
                const mod = isMacPlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
                if (e.key === 'Enter' && mod && !e.altKey && !e.shiftKey) {
                  e.preventDefault()
                  if (!e.repeat) {
                    onEnter()
                  }
                }
              }}
              className={cn(
                'min-h-16 min-w-0 flex-1 resize-none bg-transparent [field-sizing:content] text-sm text-foreground outline-none disabled:cursor-default disabled:opacity-50',
                placeholderTone,
                pinnedCap
              )}
            />
          ) : (
            <ImeTextarea
              {...sharedFieldProps}
              rows={1}
              // Select typed text on click; tabbing toward Submit must not replace a picked option.
              onKeyDown={(e) => {
                if (mentions.onKeyDown(e)) {
                  return
                }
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
        </div>
      </div>
      <NativeChatComposerNotices
        notices={notices}
        className={cn('mt-2', inline ? 'order-last mx-2 basis-full' : 'mx-5')}
      />
    </>
  )
}
