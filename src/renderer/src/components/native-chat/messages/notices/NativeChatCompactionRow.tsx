import { AlertCircle, ChevronRight, Minimize2 } from 'lucide-react'
import { cn } from '@/lib/class-names'

type NativeChatCompactionRowState = 'running' | 'compacted' | 'failed'

/** A compaction marks where the agent's history was summarized: a centered label between two
 *  short fading rules, so it reads as a quiet break without a line across the transcript. Each
 *  rule fades in toward the label, from whichever side the reading direction puts it on. */
export function NativeChatCompactionRow({
  label,
  sizes,
  detail,
  disclosure = false,
  state = 'compacted'
}: {
  label: string
  /** The context sizes the provider reported, such as "152k → 9.8k tokens". */
  sizes?: string
  /** A failure's whole provider detail, which the sentence may cut. */
  detail?: string
  disclosure?: boolean
  state?: NativeChatCompactionRowState
}): React.JSX.Element {
  const failed = state === 'failed'
  // Text keeps its width, so the rules give way before anything wraps; under 12px they vanish.
  const rule = cn(
    'h-px w-7 bg-size-[clamp(0px,(100%-12px)*999,100%)_100%] bg-no-repeat from-transparent',
    failed ? 'to-destructive/40' : 'to-foreground/25 dark:to-foreground/15'
  )
  const Icon = failed ? AlertCircle : disclosure ? ChevronRight : Minimize2
  return (
    <span
      role={disclosure ? undefined : 'separator'}
      aria-label={sizes ? `${label} · ${sizes}` : label}
      title={detail}
      className={cn(
        'flex items-center justify-center py-3 text-sm',
        failed ? 'text-destructive' : 'text-chat-foreground-faint'
      )}
    >
      <span aria-hidden className={cn('bg-linear-to-r rtl:bg-linear-to-l', rule)} />
      <span
        className={cn(
          'max-w-full shrink-0 px-2.5 text-center text-balance break-words',
          state === 'running' && 'shimmer shimmer-steps-30 motion-reduce:animate-none'
        )}
      >
        <span className="inline-block max-w-full">
          <Icon
            aria-hidden
            className={cn(
              'me-1.5 inline size-3.5 align-[-0.125em]',
              disclosure &&
                'transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none'
            )}
          />
          {label}
          {sizes ? '\u00a0·' : null}
        </span>
        {sizes ? (
          <>
            {' '}
            <span className="inline-block max-w-full tabular-nums">{sizes}</span>
          </>
        ) : null}
      </span>
      <span aria-hidden className={cn('bg-linear-to-l rtl:bg-linear-to-r', rule)} />
    </span>
  )
}
