import { Pencil } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { focusAtEnd } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { NativeChatDictationButton } from '../../../native-chat/composer/controls/NativeChatDictationButton'
import {
  MULTI_REPLY_ROW,
  MultiReplyNumber,
  QUICK_REPLY_ROW,
  QUICK_REPLY_SLOT,
  QuickReplyKey
} from './BotItemQuickReplyKey'
import type { useBotItemOtherDictation } from './use-bot-item-other-dictation'

/** The Other… row. Clicking anywhere on it types into it, as on a field. */
export function BotItemQuickReplyOtherField({
  rowRef,
  fieldRef,
  keyLabel,
  multi,
  value,
  onChange,
  dictation: { dictation, showButton, recordSelection },
  sendDisabled,
  onSend,
  onSendToBox
}: {
  rowRef: React.RefObject<HTMLDivElement | null>
  fieldRef: React.RefObject<HTMLTextAreaElement | null>
  keyLabel: string
  /** A pick-several question is sent as a whole, so its field has no Send of its own. */
  multi: boolean
  value: string
  onChange: (words: string) => void
  dictation: ReturnType<typeof useBotItemOtherDictation>
  sendDisabled: boolean
  onSend: () => void
  /** Absent where there is no comment box to answer in. */
  onSendToBox?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      ref={rowRef}
      className={cn(
        QUICK_REPLY_ROW,
        'cursor-text items-start py-[7.5px] hover:bg-foreground/5',
        multi
          ? [MULTI_REPLY_ROW, 'focus-within:ring-1']
          : 'focus-within:bg-foreground/5 focus-within:ring-2 focus-within:ring-ring/50'
      )}
      onPointerDown={(event) => {
        if (
          event.target !== fieldRef.current &&
          !(event.target instanceof Element && event.target.closest('button'))
        ) {
          event.preventDefault()
          focusAtEnd(fieldRef.current)
        }
      }}
    >
      <span className={QUICK_REPLY_SLOT}>
        {multi ? (
          <Pencil aria-hidden className="size-4 text-muted-foreground" />
        ) : (
          <QuickReplyKey label={keyLabel} />
        )}
      </span>
      <ImeTextarea
        ref={fieldRef}
        rows={1}
        dir="auto"
        value={value}
        aria-label={t('bots.items.ask.otherLabel', 'Other answer')}
        title={
          onSendToBox
            ? t(
                'bots.items.ask.otherToBox',
                'Shift+Enter answers in the comment box, to attach files'
              )
            : undefined
        }
        placeholder={t('bots.items.ask.other', 'Other…')}
        className={cn(
          'scrollbar-sleek max-h-[6lh] min-h-[1lh] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-foreground outline-none [field-sizing:content]',
          multi
            ? 'placeholder:text-[color-mix(in_srgb,var(--foreground)_60%,var(--muted-foreground))]'
            : 'placeholder:text-muted-foreground'
        )}
        onSelect={(event) => recordSelection(event.currentTarget)}
        onChange={(event) => {
          const input = event.currentTarget
          const next = input.value.replace(/[\r\n\u2028\u2029]/g, ' ')
          if (next !== input.value) {
            const caret = input.selectionEnd
            input.value = next
            input.setSelectionRange(caret, caret)
          }
          recordSelection(input, next)
          onChange(next)
          if (
            event.nativeEvent instanceof InputEvent &&
            event.nativeEvent.inputType === 'insertFromPaste' &&
            input.selectionEnd === next.length
          ) {
            input.scrollTop = input.scrollHeight
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || isImeOwnedKeyboardEvent(event)) {
            return
          }
          event.preventDefault()
          if (event.shiftKey || event.altKey) {
            // The words go after the box's own draft, which stays.
            onSendToBox?.()
          } else if (!event.repeat) {
            onSend()
          }
        }}
      />
      {showButton ? (
        <span className={QUICK_REPLY_SLOT}>
          <NativeChatDictationButton
            compact
            disabled={dictation.dictationDisabled}
            isDictating={dictation.isDictating}
            isHoldMode={dictation.isDictationHoldMode}
            onToggle={dictation.toggleDictation}
            onHoldStart={dictation.startHoldDictation}
            onHoldEnd={dictation.stopHoldDictation}
          />
        </span>
      ) : null}
      {!multi && value.trim() ? (
        <span className={QUICK_REPLY_SLOT}>
          <button
            type="button"
            disabled={sendDisabled}
            aria-label={t('bots.items.ask.sendOther', 'Send answer')}
            className="shrink-0 rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
            onClick={onSend}
          >
            <QuickReplyKey label="↵" />
          </button>
        </span>
      ) : null}
      {multi ? <MultiReplyNumber label={keyLabel} /> : null}
    </div>
  )
}
