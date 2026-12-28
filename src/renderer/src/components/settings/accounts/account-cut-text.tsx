import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { useNativeChatClippedLine } from '../../native-chat/queue/use-native-chat-clipped-line'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

/** One line that ends in "…" when it doesn't fit, with the whole text on hover. */
export function AccountCutText({
  text,
  className
}: {
  text: string
  className?: string
}): React.JSX.Element {
  const [cut, measure] = useNativeChatClippedLine(false)
  return (
    <AccountTextTooltip text={cut ? text : null}>
      <span ref={measure} className={cn('block min-w-0 max-w-full truncate', className)}>
        {text}
      </span>
    </AccountTextTooltip>
  )
}

export function AccountTextTooltip({
  text,
  children
}: {
  text: ReactNode
  children: React.ReactElement
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {text ? (
        <TooltipContent side="top" sideOffset={4} className="max-w-xs [overflow-wrap:anywhere]">
          {text}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )
}
