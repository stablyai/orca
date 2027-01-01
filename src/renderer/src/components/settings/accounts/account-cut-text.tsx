import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { useNativeChatClippedLine } from '../../native-chat/queue/use-native-chat-clipped-line'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { joinAccountDetails } from './scope/accounts-pane-runtime'

/** One line that ends in "…" when it doesn't fit, with the whole text on hover, and its hint. */
export function AccountCutText({
  text,
  hint,
  className,
  ...tooltip
}: {
  text: string
  hint?: string
  className?: string
} & Pick<ComponentProps<typeof Tooltip>, 'open' | 'onOpenChange'>): React.JSX.Element {
  const [cut, measure] = useNativeChatClippedLine(false)
  return (
    <AccountTextTooltip text={joinAccountDetails([cut ? text : null, hint])} {...tooltip}>
      <span ref={measure} className={cn('block min-w-0 max-w-full truncate', className)}>
        {text}
      </span>
    </AccountTextTooltip>
  )
}

export function AccountTextTooltip({
  text,
  children,
  ...tooltip
}: {
  text: ReactNode
  children: React.ReactElement
} & Pick<ComponentProps<typeof Tooltip>, 'open' | 'onOpenChange'>): React.JSX.Element {
  return (
    <Tooltip {...tooltip}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {text ? (
        <TooltipContent side="top" sideOffset={4} className="max-w-xs [overflow-wrap:anywhere]">
          {text}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}
