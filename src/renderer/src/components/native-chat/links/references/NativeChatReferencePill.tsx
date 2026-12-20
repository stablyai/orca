import type { ReactNode } from 'react'
import { Minus } from 'lucide-react'
import { cn } from '@/lib/class-names'

// In the pill's own padding, not in the line, so a glyph never wraps away from the word beside it.
// Not a flex box: Chromium copies a line break around any flex item, and the sentence must copy whole.
const GLYPH =
  'absolute size-[1em] text-center select-none [&>*]:relative [&>*]:top-1/2 [&>*]:-translate-y-1/2 [&>*]:align-top [&>svg]:inline'

/** A link's words as an inline pill: what it opens, the words, and its state as a glyph whose shape and
 *  color both say it. The glyph keeps its room from the first paint, so nothing moves when it is read.
 *  Copying gives the link's own text: `source` where the pill shows a shorter `label` in its place. */
export function NativeChatReferencePill({
  icon,
  state,
  stateLabel,
  label,
  source,
  children,
  ref
}: {
  icon: ReactNode
  /** Null until it is read, and where it can't be: a dash, unlike any state. */
  state: ReactNode
  /** The state in words, for a screen reader. */
  stateLabel?: string | null
  label?: string
  source?: string
  children?: ReactNode
  ref?: React.Ref<HTMLSpanElement>
}): React.JSX.Element {
  return (
    <span
      ref={ref}
      data-chat-reference=""
      className="box-decoration-clone rounded-full bg-chat-foreground/[0.07] px-[0.45em] py-[0.1em] text-chat-foreground transition-colors hover:bg-chat-foreground/[0.12]"
    >
      <span className={cn('relative ps-[1.35em] pe-[1.35em]', label && 'whitespace-nowrap')}>
        <span aria-hidden className={cn(GLYPH, 'start-0 top-[0.15em]')}>
          {icon}
        </span>
        {label === undefined ? (
          children
        ) : (
          <>
            <span className="select-none">{label}</span>
            <span aria-hidden data-copy-text={source}>
              {source}
            </span>
          </>
        )}
        {stateLabel ? <span className="sr-only select-none">, {stateLabel}</span> : null}
        {/* No offsets: it stays right after the last word, on whichever line that is. */}
        <span aria-hidden className={cn(GLYPH, 'ms-[0.35em] mt-[calc((1lh-1em)/2)]')}>
          {state ?? <Minus className="size-[0.7em] opacity-60" />}
        </span>
      </span>
    </span>
  )
}
