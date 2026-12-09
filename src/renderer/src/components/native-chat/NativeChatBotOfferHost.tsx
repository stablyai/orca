import { Server, ServerOff } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

/** Where an offer's bot runs, as a bot's header says it; red and slashed, saying why, when it can't. */
export function NativeChatBotOfferHost(props: { host: string; problem: string | null }) {
  const { host, problem } = props
  const t = useTranslate()
  const Icon = problem ? ServerOff : Server
  const tone = problem ? 'text-destructive' : 'text-muted-foreground'
  return (
    <Tooltip open={problem ? undefined : false}>
      <TooltipTrigger asChild>
        <div
          tabIndex={problem ? 0 : undefined}
          className={`mt-2.5 mb-0.5 flex w-fit last:mb-1 max-w-full items-center gap-1 rounded-sm text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring ${tone}`}
        >
          <Icon className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{t('bots.panel.runsOn', 'Runs on {{host}}', { host })}</span>
          {problem ? <span className="sr-only">{problem}</span> : null}
        </div>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {problem}
      </TooltipContent>
    </Tooltip>
  )
}
