import { useLayoutEffect, useRef } from 'react'
import { Pencil } from 'lucide-react'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { cn } from '@/lib/class-names'
import { APPROVAL_DECLINE_WORDS_MAX_LENGTH } from '../../../../../shared/agent-session/requests/prompts/agent-session-approval-decline'
import { replacesComposerMidDraft } from './native-chat-prompt-card-draft-handoff'
import type { NativeChatApprovalDeclineWords } from './use-native-chat-approval-decline-words'

/** An approval card's reply field. Typing on the card starts the reply: a character key moves focus
 *  here, which takes that key. Not on a card that replaced a draft being typed, whose next keys and
 *  Enter were meant for the message; there the field is clicked into. */
export function NativeChatApprovalDeclineField({
  quiet,
  ...words
}: NativeChatApprovalDeclineWords & { quiet: boolean }): React.JSX.Element {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const card = inputRef.current?.closest<HTMLElement>('[data-native-chat-approval-card]')
    if (!card || replacesComposerMidDraft(card)) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event
      const modified = event.ctrlKey || event.metaKey || event.altKey || event.isComposing
      const inField = target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement
      // A paste lands here too, not on the focused answer.
      const paste = event.key === 'v' && (event.metaKey || event.ctrlKey) && !event.altKey
      if (((/^\S$/.test(event.key) && !modified) || paste) && !inField) {
        inputRef.current?.focus()
      }
    }
    card.addEventListener('keydown', onKeyDown)
    return () => card.removeEventListener('keydown', onKeyDown)
  }, [])
  return (
    <div
      data-native-chat-dock-pinned=""
      className={cn(
        'flex shrink-0 items-start gap-2 bg-foreground/5 outline-offset-2 outline-foreground/45 has-[textarea:focus-visible]:outline-[1.5px] has-[textarea:focus-visible]:outline-solid',
        quiet ? 'ml-5 rounded-md px-2.5 py-1' : 'rounded-[10px] px-3 py-2'
      )}
    >
      <Pencil aria-hidden className="mt-[0.3lh] size-3.5 shrink-0 text-muted-foreground" />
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
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            if (!event.repeat && words.value.trim()) {
              words.onSend()
            }
            return
          }
          // Esc leaves typed words for the card; on an empty field it reaches the card's cancel.
          if (event.key === 'Escape' && words.value.trim()) {
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.closest<HTMLElement>('[data-native-chat-approval-card]')?.focus()
          }
        }}
        placeholder={words.placeholder}
        className="scrollbar-sleek max-h-[6lh] min-h-[1lh] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-sm text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground disabled:cursor-default disabled:opacity-50"
      />
    </div>
  )
}
