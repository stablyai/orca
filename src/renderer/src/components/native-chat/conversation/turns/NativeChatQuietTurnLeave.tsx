import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'

/** A quiet turn's row, bar or live line while the turn settles: it fades as its space closes with the
 *  gap that goes with it, so nothing below jumps when it goes: the row's own gap above or below (its
 *  bar), or the transcript's gap before a whole row (`row`) or the live line (`line`). `over`
 *  only fades, laid over what replaces it. */
export function NativeChatQuietTurnLeave({
  gap,
  after,
  children
}: {
  gap: 'above' | 'below' | 'row' | 'line' | 'over'
  /** How the gap below changes once this is gone; it closes or opens in the same step. */
  after?: 'joins' | 'parts'
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      className="native-chat-quiet-turn-leave"
      data-gap={gap}
      data-after={after}
      aria-hidden
      inert
    >
      {/* The padding keeps what a child's negative margins (a join) pull past its box unclipped. */}
      <div className={cn('-mt-2.5 -mb-2 min-h-0 pt-2.5 pb-2', gap !== 'over' && 'overflow-hidden')}>
        {children}
      </div>
    </div>
  )
}
