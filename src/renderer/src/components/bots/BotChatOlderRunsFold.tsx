import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  botChatOlderRunsLabel,
  type BotChatOlderRuns
} from '../../../../shared/bots/bot-chat-tree-view'
import { BotFoldChevron } from './BotFoldChevron'

/** The line under a run that folds its automation's older runs, and those runs while it is open. */
export function BotChatOlderRunsFold({
  runs,
  open,
  onOpen,
  children
}: {
  runs: BotChatOlderRuns
  open: boolean
  onOpen: (open: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const label = botChatOlderRunsLabel(t, runs.chats.length)
  const unread = !open && runs.unread
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-label={unread ? `${label} · ${t('bots.chats.unread', 'Unread')}` : undefined}
        className={cn(
          '-mt-1 mb-1 flex h-6 w-full cursor-pointer items-center gap-1 rounded-md pr-2 pl-8 text-2xs hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none',
          unread ? 'font-semibold text-foreground' : 'text-muted-foreground'
        )}
        onClick={() => onOpen(!open)}
      >
        <span className="min-w-0 truncate">{label}</span>
        <BotFoldChevron open={open} className="size-3" />
      </button>
      {open ? <div className="mb-2 flex flex-col pl-2.5">{children}</div> : null}
    </>
  )
}
