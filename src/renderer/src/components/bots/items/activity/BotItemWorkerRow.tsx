// One linked worker in an item's Activity: what it works on, how it is doing, and how long it has taken.
import { CircleCheck, CircleX, Play } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Badge } from '@/components/ui/badge'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useNow } from '@/lib/window-activity/use-now'
import { readRegisteredAgentIcon } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { agentTypeToIconAgent } from '#shared/agent-status/presentation/agent-type-icon-agent'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { isRegisteredCustomAgentId } from '#shared/agent-status/presentation/custom-agent-label-registry'
import {
  botItemWorkerMs,
  botItemWorkerStatus,
  botItemWorkerStopReason,
  type BotItemActivityEntry,
  type BotItemWorkerStatus
} from '#shared/bots/items/bot-item-activity'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { NativeChatMessageTimestamp } from '../../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { BOT_ITEM_ACTOR } from './BotItemEventCard'
import { BOT_ITEM_RAIL_ICON, BOT_ITEM_RAIL_ROW } from './bot-item-activity-rail'

type WorkerLink = Extract<BotItemActivityEntry, { kind: 'worker' }>['link']

function workerAgentMonogram(agent: string): string {
  const parts = agent
    .trim()
    .split(/[\s_-]+/)
    .map((part) => part.replace(/[^A-Za-z0-9]/g, ''))
    .filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase()
  }
  const word = parts[0] ?? ''
  return word.slice(0, 2).toUpperCase() || '?'
}

function WorkerAgentIcon({ agent }: { agent: unknown }): React.JSX.Element {
  // The desktop renderer does not parse the schema, so a non-string agent must be handled here.
  const trimmed = typeof agent === 'string' ? agent.trim() : undefined
  const knownOrCustom = trimmed && trimmed !== 'unknown' ? trimmed : null
  const iconAgent =
    agentTypeToIconAgent(knownOrCustom) ??
    (knownOrCustom &&
    (isRegisteredCustomAgentId(knownOrCustom) || readRegisteredAgentIcon(knownOrCustom) !== null)
      ? knownOrCustom
      : null)
  const name = iconAgent
    ? getAgentLabel(iconAgent)
    : knownOrCustom
      ? formatAgentTypeLabel(knownOrCustom)
      : undefined
  return (
    <span
      className={cn(
        'flex h-[18px] w-5 shrink-0 items-center justify-center self-center bg-sidebar group-hover/worker:bg-transparent',
        BOT_ITEM_RAIL_ICON
      )}
      role={name ? 'img' : undefined}
      title={name}
      aria-label={name}
    >
      {iconAgent ? (
        <AgentIcon agent={iconAgent} size={14} monochrome />
      ) : knownOrCustom ? (
        // Two-letter 18px/8px chip for logo-less agents (intentionally distinct from the status-row letter icon).
        <span
          className="inline-flex size-[18px] items-center justify-center rounded-[4px] bg-foreground/[0.08] text-[8px] leading-none font-semibold tracking-normal text-current"
          aria-hidden
        >
          {workerAgentMonogram(knownOrCustom)}
        </span>
      ) : (
        <Play className="size-3" aria-hidden />
      )}
    </span>
  )
}

function statusLabel(status: BotItemWorkerStatus, t: Translate): string {
  switch (status) {
    case 'working':
      return t('bots.items.activity.workerStatus.working', 'In progress')
    case 'completed':
      return t('bots.items.activity.workerStatus.completed', 'Completed')
    case 'failed':
      return t('bots.items.activity.workerStatus.failed', 'Failed')
    case 'stopped':
      return t('bots.items.activity.workerStatus.stopped', 'Stopped')
    case 'unknown':
      return t('bots.items.activity.workerStatus.unknown', 'Status unknown')
  }
}

function StatusIcon({ status }: { status: BotItemWorkerStatus }): React.JSX.Element {
  switch (status) {
    case 'working':
      return <AgentStateDot state="working" size="md" title={null} />
    case 'completed':
      return <CircleCheck aria-hidden />
    case 'failed':
      return <CircleX className="text-destructive" aria-hidden />
    case 'stopped':
      return <AgentStateDot state="interrupted" size="md" title={null} />
    case 'unknown':
      return <AgentStateDot state="unverifiable" size="md" title={null} />
  }
}

function WorkerTime({ link }: { link: WorkerLink }): React.JSX.Element | null {
  const t = useTranslate()
  const now = useNow(1_000, botItemWorkerStatus(link) === 'working')
  const ms = botItemWorkerMs(link, now)
  return ms === null ? null : (
    <span className="tabular-nums">{formatNativeChatDuration(ms / 1000, t)}</span>
  )
}

export function BotItemWorkerRow({ link }: { link: WorkerLink }): React.JSX.Element {
  const t = useTranslate()
  const title = link.title ?? link.ref
  const status = botItemWorkerStatus(link)
  const outcome = botItemWorkerStopReason(link) ?? link.report?.subject
  return (
    <div
      className={cn(
        'group/worker relative grid grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-x-2 rounded-md px-4 py-1.5 text-[13px] leading-5 text-muted-foreground hover:bg-foreground/[0.04]',
        BOT_ITEM_RAIL_ROW
      )}
    >
      <WorkerAgentIcon agent={link.agent} />
      <span
        title={title}
        className={cn('line-clamp-2 min-w-0 [overflow-wrap:anywhere]', BOT_ITEM_ACTOR)}
      >
        {title}
      </span>
      <NativeChatMessageTimestamp
        timestamp={link.startedAt}
        className="text-2xs leading-5 whitespace-nowrap text-muted-foreground"
      />
      <div className="col-start-2 col-end-4 mt-1 flex min-w-0 flex-col gap-1">
        <span className="flex items-center gap-2 text-xs">
          <Badge variant={status === 'completed' ? 'success' : 'outline'}>
            <StatusIcon status={status} />
            {statusLabel(status, t)}
          </Badge>
          <WorkerTime link={link} />
        </span>
        {outcome ? (
          <span className="line-clamp-3 text-pretty [overflow-wrap:anywhere]">{outcome}</span>
        ) : null}
      </div>
    </div>
  )
}
