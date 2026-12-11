import { useState } from 'react'
import { STATE_INDICATOR_TOOLTIP_DELAY_MS } from '@/components/agent/status/StateIndicatorTooltip'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useNow } from '@/lib/window-activity/use-now'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { formatNativeChatDuration } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import type { OrchestrationSessionWorker } from '../../../../shared/orchestration-session-workers'

function WorkerWaitingTooltipList({
  workers
}: {
  workers: readonly OrchestrationSessionWorker[]
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const now = useNow(1_000, true)

  const heading =
    workers.length === 1
      ? t('bots.groups.thread.activeWorkerHeading', 'Active worker')
      : t('bots.groups.thread.activeWorkersHeading', 'Active workers ({{count}})', {
          count: workers.length
        })

  return (
    <div className="space-y-1.5">
      <div className="font-semibold">{heading}</div>
      <ul className="space-y-1">
        {workers.map((worker) => {
          const title = worker.title.trim() || t('bots.activity.worker', 'Worker')
          const role = worker.agent && isTuiAgent(worker.agent) ? getAgentLabel(worker.agent) : null
          const elapsed = formatNativeChatDuration(Math.max(0, (now - worker.startedAt) / 1000))
          return (
            <li
              key={worker.dispatchId}
              className="flex items-baseline justify-between gap-3 text-background/90"
            >
              <span className="flex min-w-0 items-baseline gap-1">
                <span className="min-w-0 truncate">{title}</span>
                {role ? <span className="shrink-0 text-background/70">{`· ${role}`}</span> : null}
              </span>
              <span className="shrink-0 text-background/75 tabular-nums">{elapsed}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Inline header indicator shown when a resident bot's turn finished while its dispatched workers are still unsettled. */
export function BotGroupTurnWorkerWaitingBadge({
  workers
}: {
  workers: readonly OrchestrationSessionWorker[]
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const [open, setOpen] = useState(false)

  if (workers.length === 0) {
    return null
  }

  const label =
    workers.length === 1
      ? t('bots.groups.thread.waitingForWorker', 'Waiting for worker…')
      : t('bots.groups.thread.waitingForWorkers', 'Waiting for {{count}} workers…', {
          count: workers.length
        })

  return (
    <Tooltip
      open={open}
      onOpenChange={setOpen}
      delayDuration={STATE_INDICATOR_TOOLTIP_DELAY_MS}
      disableHoverableContent={false}
    >
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          data-turn-waiting-workers={workers.length}
          className="inline-flex shrink-0 cursor-default items-center rounded-md bg-agent-working-text/10 px-1.5 py-0.5 text-xs font-medium text-agent-working-text tabular-nums outline-none transition-colors hover:bg-agent-working-text/15 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
        >
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={6}
        collisionPadding={8}
        wrap="normal"
        className="pointer-events-auto max-w-[340px]"
      >
        {open ? <WorkerWaitingTooltipList workers={workers} /> : null}
      </TooltipContent>
    </Tooltip>
  )
}
