import { Server, ServerOff } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** Where an offer's bot runs, as a bot's header says it; red and slashed, saying why, when it can't. */
export function NativeChatBotOfferHost(props: { host: string; problem: string | null }) {
  const { host, problem } = props
  const Icon = problem ? ServerOff : Server
  const tone = problem ? 'text-destructive' : 'text-muted-foreground'
  return (
    <Tooltip open={problem ? undefined : false}>
      <TooltipTrigger asChild>
        <span
          tabIndex={problem ? 0 : undefined}
          className={`inline-flex min-w-0 items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${tone}`}
        >
          <Icon className="size-3 shrink-0" aria-hidden />
          <span className="[overflow-wrap:anywhere]">{host}</span>
          {problem ? <span className="sr-only">{problem}</span> : null}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {problem}
      </TooltipContent>
    </Tooltip>
  )
}
