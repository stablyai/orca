import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { NativeChatDictationButton } from '../../native-chat/composer/controls/NativeChatDictationButton'
import { QUICK_REPLY_OPTION_SLOT, QUICK_REPLY_ROW, QuickReplyKey } from './BotItemQuickReplyOption'
import type { useBotItemOtherDictation } from './use-bot-item-other-dictation'

/** The Other… row: a one-line field for typed words, with dictation and a send key. */
export function BotItemQuickReplyOtherRow({
  rowRef,
  fieldRef,
  otherKey,
  value,
  onChange,
  dictation: { dictation, showButton: showDictation, recordSelection },
  showSend,
  onSend,
  onSendToBox
}: {
  rowRef: React.RefObject<HTMLDivElement | null>
  fieldRef: React.RefObject<HTMLTextAreaElement | null>
  otherKey: number
  value: string
  onChange: (words: string) => void
  dictation: ReturnType<typeof useBotItemOtherDictation>
  showSend: boolean
  onSend: () => void
  onSendToBox: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    // Clicking anywhere on the row types into it, as on a field.
    <div
      ref={rowRef}
      className={cn(
        QUICK_REPLY_ROW,
        'cursor-text items-start py-[7.5px] focus-within:bg-foreground/5 hover:bg-foreground/5'
      )}
      onPointerDown={(event) => {
        if (
          event.target !== fieldRef.current &&
          !(event.target instanceof Element && event.target.closest('button'))
        ) {
          event.preventDefault()
          fieldRef.current?.focus()
        }
      }}
    >
      <span className={QUICK_REPLY_OPTION_SLOT}>
        <QuickReplyKey label={String(otherKey)} />
      </span>
      <ImeTextarea
        ref={fieldRef}
        rows={1}
        dir="auto"
        value={value}
        aria-label={t('bots.items.ask.otherLabel', 'Other answer')}
        title={t(
          'bots.items.ask.otherToBox',
          'Shift+Enter answers in the comment box, to attach files'
        )}
        placeholder={t('bots.items.ask.other', 'Other…')}
        className="scrollbar-sleek max-h-[6lh] min-h-[1lh] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground"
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
            onSendToBox()
          } else if (!event.repeat) {
            onSend()
          }
        }}
      />
      {showDictation ? (
        <span className={QUICK_REPLY_OPTION_SLOT}>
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
      {showSend ? (
        <span className={QUICK_REPLY_OPTION_SLOT}>
          <button
            type="button"
            aria-label={t('bots.items.ask.sendOther', 'Send answer')}
            className="shrink-0 rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={onSend}
          >
            <QuickReplyKey label="↵" />
          </button>
        </span>
      ) : null}
    </div>
  )
}
