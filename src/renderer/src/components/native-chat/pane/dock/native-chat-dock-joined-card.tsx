import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'

/** The box at the dock's bottom a card joins: the composer, the prompt card standing in for it,
 *  or standalone when neither joinable surface is shown (e.g. a server outage card). */
export type NativeChatDockJoinTarget = 'composer' | 'prompt' | 'standalone'

type JoinedCard = { target: NativeChatDockJoinTarget; card: ReactNode }

const NativeChatDockJoinedCardContext = createContext<JoinedCard | null>(null)

export const NativeChatDockJoinedCardProvider = NativeChatDockJoinedCardContext.Provider

/** The card to draw flush on top of this box, or null. The box squares its top corners while it shows. */
export function useNativeChatDockJoinedCard(target: NativeChatDockJoinTarget): ReactNode {
  const joined = useContext(NativeChatDockJoinedCardContext)
  return joined?.target === target ? joined.card : null
}

/** Shared shell for a dock card joined to the top of the composer or question card (usage-limit,
 *  and future account/sign-in states). Detached surfaces round and close its bottom border. */
export function NativeChatDockJoinedCardFrame({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      data-native-chat-joined-card=""
      className={cn(
        '@container pointer-events-auto rounded-t-xl border border-b-0 border-chat-composer-border bg-muted text-xs',
        className
      )}
      {...rest}
    >
      {children}
    </div>
  )
}

/** Draws a joined dock card standing on its own (8px gap, fully rounded, bottom border closed)
 *  above surfaces it should not fuse with (approval cards, folded question strips, outage cards). */
export function NativeChatDockDetachedCardSlot({
  card,
  className
}: {
  card: ReactNode
  className?: string
}): React.JSX.Element | null {
  return card === null ? null : (
    <div className={cn('shrink-0', className)}>
      <div className="mx-auto w-full max-w-(--chat-content-max-width) px-[max(calc(var(--spacing)*3),var(--native-chat-scrollbar-track-reserve,0px))] pt-2 sm:px-[max(calc(var(--spacing)*4),var(--native-chat-scrollbar-track-reserve,0px))]">
        <div className="pointer-events-auto [&_[data-native-chat-joined-card]]:rounded-lg [&_[data-native-chat-joined-card]]:border-b">
          {card}
        </div>
      </div>
    </div>
  )
}

/** Renders a joined card targeted to `'standalone'` when no joinable composer/prompt surface is shown. */
export function NativeChatDockStandaloneJoinedCardSlot(): React.JSX.Element | null {
  return <NativeChatDockDetachedCardSlot card={useNativeChatDockJoinedCard('standalone')} />
}
