import { Check } from 'lucide-react'
import { cn } from '@/lib/class-names'

/** A picked answer's tile, in the theme's own color. */
export const ANSWER_OPTION_PICKED = 'border-primary/60 bg-primary/7'

/** Marks the answer the agent suggests. */
export const ANSWER_OPTION_SUGGESTED =
  'inline-block rounded-full bg-status-success/16 px-1.5 align-[1px] text-2xs leading-4 font-semibold whitespace-nowrap text-status-success'

/** An answer's number, or a check once picked: round to pick one, square to pick several. */
export function NativeChatAnswerOptionBadge({
  label,
  multiSelect = false,
  selected = false
}: {
  label?: string
  multiSelect?: boolean
  selected?: boolean
}): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-native-chat-question-indicator={multiSelect ? 'checkbox' : 'radio'}
      className={cn(
        'flex size-5 shrink-0 items-center justify-center text-2xs font-semibold tabular-nums transition-colors',
        multiSelect ? 'rounded-sm' : 'rounded-full',
        selected ? 'bg-primary text-primary-foreground' : 'bg-foreground/7 text-muted-foreground'
      )}
    >
      {selected ? (
        <Check className="size-3" strokeWidth={3} />
      ) : label ? (
        <span data-native-chat-question-key={label}>{label}</span>
      ) : null}
    </span>
  )
}
