import { useLayoutEffect, useRef } from 'react'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { focusAtEnd } from '@/lib/text-input/focus/editable-target'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import {
  nativeChatEnterAction,
  nativeChatSendShortcut
} from '../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { APPROVAL_DECLINE_WORDS_MAX_LENGTH } from '../../../../../shared/agent-session/requests/prompts/agent-session-approval-decline'
import { replacesComposerMidDraft } from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import type { NativeChatApprovalDeclineWords } from './use-native-chat-approval-decline-words'

/** An approval card's footer: a reply line beside the answers, under a hairline across the card.
 *  Typing on the card starts the reply: a character key moves focus here, which takes that key. Not
 *  on a card that replaced a draft being typed, whose next keys and Enter were meant for the
 *  message; there the line is clicked into. With words typed, `children` are only the decline. */
export function NativeChatApprovalReplyFooter({
  words,
  quiet,
  joined,
  wrapOptions,
  children
}: {
  words: NativeChatApprovalDeclineWords
  quiet: boolean
  joined: boolean
  wrapOptions: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const sendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const typed = words.value.trim() !== ''
  // The quiet card's tighter padding; the dock and full cards share the wider one.
  const compact = quiet && !joined
  useLayoutEffect(() => {
    const card = inputRef.current?.closest<HTMLElement>('[data-native-chat-approval-card]')
    if (!card || replacesComposerMidDraft(card)) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event
      const modified = event.ctrlKey || event.metaKey || event.altKey || event.isComposing
      const inField = target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement
      if (/^\S$/.test(event.key) && !modified && !inField) {
        focusAtEnd(inputRef.current)
      }
    }
    card.addEventListener('keydown', onKeyDown)
    return () => card.removeEventListener('keydown', onKeyDown)
  }, [])
  const clear = (): void => {
    words.onChange('')
    inputRef.current?.focus()
  }
  return (
    <div
      data-native-chat-approval-actions="true"
      data-native-chat-dock-pinned=""
      className={cn(
        'flex shrink-0 flex-wrap items-end gap-x-2 gap-y-1 border-t border-border transition-colors has-[textarea:focus-visible]:border-ring',
        compact ? '-mx-2.5 -mb-2 mt-0.5 py-1.5 pr-2 pl-[30px]' : '-mx-4 -mb-3 mt-1 px-4 py-2'
      )}
    >
      <div className={cn('flex min-w-[min(100%,12rem)] flex-1', compact ? 'py-0.5' : 'py-1.5')}>
        <ImeTextarea
          ref={inputRef}
          dir="auto"
          rows={1}
          aria-label={words.placeholder}
          disabled={words.disabled}
          value={words.value}
          maxLength={APPROVAL_DECLINE_WORDS_MAX_LENGTH}
          onChange={(event) => words.onChange(event.target.value)}
          onKeyDown={(event) => {
            const enter = nativeChatEnterAction(event, sendShortcut, isMacPlatform())
            if (enter === 'send' || enter === 'alternate') {
              event.preventDefault()
              if (!event.repeat && typed) {
                words.onSend()
              }
              return
            }
            // A text area does not break the line on Alt+Enter on every platform.
            if (enter === 'newline' && event.altKey) {
              event.preventDefault()
              event.currentTarget.ownerDocument.execCommand('insertText', false, '\n')
              return
            }
            // Esc clears typed words; on an empty line it reaches the card's cancel.
            if (event.key === 'Escape' && !event.nativeEvent.isComposing && words.value !== '') {
              event.preventDefault()
              event.stopPropagation()
              words.onChange('')
            }
          }}
          placeholder={words.placeholder}
          className="scrollbar-sleek max-h-[6lh] min-h-[1lh] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-sm text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground disabled:cursor-default disabled:opacity-50"
        />
      </div>
      <div
        className={cn(
          'ml-auto flex max-w-full flex-wrap items-center justify-end',
          compact ? 'gap-1.5' : 'gap-2',
          wrapOptions && '[&>button]:h-auto [&>button]:min-h-6 [&>button]:py-1'
        )}
      >
        {typed ? (
          <button
            type="button"
            disabled={words.disabled}
            // Named apart from the card's own Cancel, which stops the turn.
            aria-label={t('components.native-chat.approval.cancelWordsLabel', 'Cancel note')}
            onClick={clear}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
              compact ? 'h-6 px-2 text-xs font-medium' : 'px-3 py-1.5 text-sm font-semibold'
            )}
          >
            {t('components.native-chat.approval.cancelWords', 'Cancel')}
            <span aria-hidden className="text-3xs font-medium leading-none opacity-70">
              {t('components.native-chat.approval.escKey', 'Esc')}
            </span>
          </button>
        ) : null}
        {children}
      </div>
    </div>
  )
}
