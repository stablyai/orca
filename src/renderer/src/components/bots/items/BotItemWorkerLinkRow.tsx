import { Square } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemWorkerState } from '../../../../../shared/bots/bot-items'
import {
  botItemWorkerRow,
  type BotItemLinkRow
} from '../../../../../shared/bots/bot-item-link-rows'
import {
  botChatTreeWorkerOpen,
  botChatTreeWorkerRunning,
  WorkerStateIcon
} from '../BotChatTreeWorkerRow'
import { useWorkerStop, WorkerActivityDetails } from '../WorkerActivityRow'
import { BotItemLinkLine, BotItemLinkName } from './BotItemLinkLine'

function workerWords(t: Translate, state: BotItemWorkerState): string | null {
  switch (state) {
    case 'working':
      return t('bots.items.link.running', 'Running')
    case 'completed':
    case 'missing':
      return t('bots.items.link.finished', 'Finished')
    case 'failed':
      return t('bots.items.link.failed', 'Failed')
    case 'stopped':
      return t('bots.items.link.stopped', 'Stopped')
    case 'unknown':
      return null
  }
}

/** A worker, as the Chats tab offers it: open on click, its details card on hover or focus, and Stop in
 *  the row's slot while it runs, shown on hover or focus (always on touch). */
export function BotItemWorkerLinkRow({
  bot,
  chat,
  link
}: {
  bot: Bot
  chat: string
  link: Extract<BotItemLinkRow, { kind: 'worker' }>['link']
}): React.JSX.Element {
  const t = useTranslate()
  const worker = botItemWorkerRow(link)
  const open = botChatTreeWorkerOpen(bot, worker)
  const canStop = botChatTreeWorkerRunning(worker) && Boolean(worker.dispatchId)
  const { stopping, stop } = useWorkerStop(worker.dispatchId ?? '', botTarget(bot), worker.title)
  const words = workerWords(t, link.state)
  return (
    <HoverCard openDelay={400} closeDelay={100}>
      <BotItemLinkLine
        icon={<WorkerStateIcon state={worker.state} />}
        name={<BotItemLinkName>{worker.title}</BotItemLinkName>}
        // A narrow pane drops the words: the state icon still says it.
        label={words ? <span className="@max-[300px]:hidden">{words}</span> : null}
        disabled={!open}
        onClick={open}
        wrap={(button) => <HoverCardTrigger asChild>{button}</HoverCardTrigger>}
        slot={
          canStop ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={t('bots.activity.stopWorker', 'Stop {{value0}}', {
                    value0: worker.title
                  })}
                  disabled={stopping}
                  onClick={stop}
                  className="invisible flex size-4 items-center justify-center rounded-sm text-muted-foreground outline-none group-focus-within/link:visible group-hover/link:visible hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 [@media(hover:none)]:visible"
                >
                  <Square className="size-2.5 fill-current" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{t('bots.activity.stop', 'Stop')}</TooltipContent>
            </Tooltip>
          ) : null
        }
      />
      <HoverCardContent side="bottom" align="start" variant="workspace-details">
        <WorkerActivityDetails
          title={worker.title}
          agent={worker.agent}
          summary={worker.summary}
          chat={chat}
          workspaceId={worker.worktreeId ?? null}
        />
      </HoverCardContent>
    </HoverCard>
  )
}
