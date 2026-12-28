import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotItemQuickReply } from '../../../../../../shared/bots/items/bot-item-ask'
import {
  ANSWER_OPTION_PICKED,
  ANSWER_OPTION_SUGGESTED,
  NativeChatAnswerOptionBadge
} from '../../../native-chat/prompts/NativeChatAnswerOptionBadge'
import { QUICK_REPLY_REST, QUICK_REPLY_ROW, QUICK_REPLY_SLOT } from './BotItemQuickReplyKey'

export function BotItemQuickReplyOption({
  reply,
  position,
  multi,
  pressed,
  disabled,
  buttonRef,
  onActivate
}: {
  reply: BotItemQuickReply
  /** Its place in the list from 1, which is also its key. */
  position: number
  multi: boolean
  /** Checked or picked before; undefined when the question holds no pick to show. */
  pressed: boolean | undefined
  disabled: boolean
  buttonRef: React.RefCallback<HTMLButtonElement>
  /** `edit`: Alt- or Shift-click. */
  onActivate: (edit: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      aria-pressed={pressed}
      className={cn(
        QUICK_REPLY_ROW,
        'items-start py-[7.5px] outline-none focus:relative focus:z-10 focus:ring-2 focus:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
        'shadow-xs',
        pressed ? ANSWER_OPTION_PICKED : QUICK_REPLY_REST
      )}
      onClick={(event) => onActivate(event.altKey || event.shiftKey)}
    >
      <span className={QUICK_REPLY_SLOT}>
        <NativeChatAnswerOptionBadge
          label={String(position)}
          multiSelect={multi}
          selected={pressed}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block break-words font-medium text-foreground">
          {reply.label}
          {reply.recommended ? (
            <>
              {' '}
              <span className={ANSWER_OPTION_SUGGESTED}>
                {t('bots.items.ask.suggested', 'Suggested')}
              </span>
            </>
          ) : null}
        </span>
        {reply.detail ? (
          <span className="block break-words text-xs text-muted-foreground">{reply.detail}</span>
        ) : null}
      </span>
    </button>
  )
}
