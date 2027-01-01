import { useLayoutEffect, useRef } from 'react'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { focusAtEnd } from '@/lib/text-input/focus/editable-target'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import {
  nativeChatEnterAction,
  nativeChatSendShortcut
} from '#shared/native-chat/input/composer/native-chat-send-shortcut'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { APPROVAL_DECLINE_WORDS_MAX_LENGTH } from '#shared/agent-session/requests/prompts/agent-session-approval-decline'
import {
  replacesComposerMidDraft,
  tookOverPastDraft
} from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import type { NativeChatApprovalDeclineWords } from './use-native-chat-approval-decline-words'

/** An approval card's footer: a reply field across the card, above the answers.
 *  Typing on the card starts the reply: a character key moves focus here, which takes that key. Not
 *  on a card that replaced a draft being typed, whose next keys and Enter were meant for the
 *  message; there the field is clicked into. With words typed, `children` are only the decline. */
export function NativeChatApprovalReplyFooter({
  answersRef,
  words,
  wasRead,
  wrapOptions,
  leading,
  children
}: {
  answersRef: React.RefObject<HTMLDivElement | null>
  words: NativeChatApprovalDeclineWords
  wasRead: (press: KeyboardEvent) => boolean
  wrapOptions: boolean
  /** Sits at the start of the answers' row. */
  leading?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const sendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // The reply began with a key pressed before the card could be read, maybe meant for a message.
  const beganUnread = useRef(false)
  const typed = words.value.trim() !== ''
  useLayoutEffect(() => {
    const card = inputRef.current?.closest<HTMLElement>('[data-native-chat-approval-card]')
    if (!card || replacesComposerMidDraft(card)) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event
      const modified = event.ctrlKey || event.metaKey || event.altKey || event.isComposing
      const inField = target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement
      if (/^\S$/.test(event.key) && !modified && !inField && !tookOverPastDraft(card)) {
        beganUnread.current = !wasRead(event)
        focusAtEnd(inputRef.current)
      }
    }
    card.addEventListener('keydown', onKeyDown)
    return () => card.removeEventListener('keydown', onKeyDown)
  }, [wasRead])
  const clear = (): void => {
    words.onChange('')
    inputRef.current?.focus()
  }
  return (
    <div
      ref={answersRef}
      data-native-chat-approval-actions="true"
      data-native-chat-dock-pinned=""
      className="@container flex shrink-0 flex-col gap-3"
    >
      <ImeTextarea
        ref={inputRef}
        dir="auto"
        rows={1}
        aria-label={words.placeholder}
        disabled={words.disabled}
        value={words.value}
        maxLength={APPROVAL_DECLINE_WORDS_MAX_LENGTH}
        onChange={(event) => words.onChange(event.target.value)}
        onPointerDown={() => (beganUnread.current = false)}
        onBlur={() => (beganUnread.current = false)}
        onKeyDown={(event) => {
          const enter = nativeChatEnterAction(event, sendShortcut, isMacPlatform())
          if (enter === 'send' || enter === 'alternate') {
            event.preventDefault()
            if (!event.repeat && typed && !beganUnread.current) {
              words.onSend()
            }
            beganUnread.current = false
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
            beganUnread.current = false
          }
        }}
        placeholder={words.placeholder}
        className="scrollbar-sleek block max-h-[calc(6lh+var(--spacing)*5+2px)] w-full resize-none overflow-y-auto rounded-lg border border-foreground/20 bg-background px-3 py-2.5 dark:bg-background/60 text-sm text-foreground outline-none transition-colors [field-sizing:content] placeholder:text-muted-foreground hover:border-foreground/30 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
      />
      <div
        className={cn(
          'flex max-w-full flex-wrap items-center justify-end gap-2 @max-sm:gap-1 @max-sm:[&>button]:px-2.5',
          wrapOptions && '[&>button]:h-auto [&>button]:min-h-8 [&>button]:py-1'
        )}
      >
        {leading ? <div className="mr-auto -ml-1.5 flex">{leading}</div> : null}
        {typed ? (
          <button
            type="button"
            disabled={words.disabled}
            // Named apart from the card's own Cancel, which stops the turn.
            aria-label={t('components.native-chat.approval.cancelWordsLabel', 'Cancel note')}
            onClick={clear}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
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
