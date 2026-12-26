import { Server, ServerOff } from 'lucide-react'
import { cn } from '@/lib/class-names'

export function NativeChatBotOfferHost({
  host,
  problem
}: {
  host: string
  problem: string | null
}) {
  const Icon = problem ? ServerOff : Server
  return (
    <span
      className={cn(
        'inline-flex min-w-0 items-center gap-1',
        problem ? 'text-destructive' : 'text-muted-foreground'
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className="[overflow-wrap:anywhere]">{host}</span>
    </span>
  )
}

export function BotOfferWarning({ message }: { message: string }) {
  return (
    <span className="flex min-w-0 items-start gap-1.5 text-xs text-destructive [overflow-wrap:anywhere]">
      <ServerOff className="mt-0.5 size-3 shrink-0" aria-hidden />
      {message}
    </span>
  )
}
