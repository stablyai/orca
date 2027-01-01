// A bot chat's row glyphs, the same in the Activity panel and the sidebar; never the bot's picture.
import type { ComponentType } from 'react'
import { Activity, CalendarClock, House, MessageSquare } from 'lucide-react'
import { GaugeMaxIcon } from '@/components/icons/GaugeMaxIcon'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { StateIndicatorTooltip } from '@/components/agent/status/StateIndicatorTooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  botChatEffectiveLive,
  botChatStoppedWorkers,
  botChatTreeWorkerHostKey,
  type BotChatEffectiveLive,
  type BotChatLiveSource
} from '#shared/bots/chat-tree/bot-chat-live'
import {
  chatRunningCount,
  type BotChatOrigin,
  type BotChatTreeChat
} from '#shared/bots/chat-tree/bot-chat-tree'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import { CONNECTOR_SOURCE_ICONS } from '../../native-chat/NativeChatConnectorAskerTag'
import { usageLimitStopTip } from '../core/BotUsageLimitMark'
import {
  useBotUsageLimitStopIndex,
  type BotUsageLimitStop,
  type BotUsageLimitStopIndex
} from '../core/use-bot-usage-limit-stops'

const ORIGIN_ICONS: Record<BotChatOrigin, ComponentType<{ className?: string }>> = {
  home: House,
  ...CONNECTOR_SOURCE_ICONS,
  automation: CalendarClock,
  side: MessageSquare
}

function knownOrigin(origin: BotChatOrigin): BotChatOrigin {
  return Object.hasOwn(ORIGIN_ICONS, origin) ? origin : 'side'
}

type ChatKind = Pick<BotChatTreeChat, 'origin' | 'homeOf'>

function useChatKindLabel({ origin, homeOf }: ChatKind): string {
  const t = useTranslate()
  if (homeOf) {
    return t('bots.chats.personHome', '{{name}}’s Home', { name: homeOf })
  }
  const kind = knownOrigin(origin)
  switch (kind) {
    case 'home':
      return t('bots.chats.home', 'Home Chat')
    case 'slack':
      return t('bots.chats.kindSlack', 'Slack thread')
    case 'linear':
      return t('bots.chats.kindLinear', 'Linear issue')
    case 'github':
      return t('bots.chats.kindGithub', 'GitHub thread')
    case 'discord':
    case 'teams':
    case 'telegram':
    case 'lark':
    case 'imessage':
      return t('bots.chats.kindConnector', '{{source}} chat', {
        source: CONNECTOR_SOURCE_NAMES[kind]
      })
    case 'plugin':
      return t('bots.chats.kindPlugin', 'Chat app')
    case 'automation':
      return t('bots.chats.kindAutomation', 'Automation run')
    case 'side':
      return t('bots.chats.kindSide', 'Side chat')
  }
}

export function resolveChatStop(
  chat: BotChatLiveSource,
  stopIndex: BotUsageLimitStopIndex,
  explicitStop?: BotUsageLimitStop | null
): {
  chatStop: BotUsageLimitStop | null
  workerStop: BotUsageLimitStop | null
  effective: BotChatEffectiveLive
  waitsOnBackgroundOnly: boolean
} {
  const sessionKey = chat.liveSessionId ?? chat.chatId
  const chatStop =
    explicitStop ??
    (sessionKey ? (stopIndex.bySession.get(sessionKey) ?? null) : null) ??
    (chat.chatId ? (stopIndex.bySession.get(chat.chatId) ?? null) : null)
  const firstStoppedWorker = botChatStoppedWorkers(chat, stopIndex.byWorkspace, stopIndex.hostId)[0]
  const firstStoppedKey = firstStoppedWorker
    ? botChatTreeWorkerHostKey(firstStoppedWorker, stopIndex.hostId)
    : null
  const workerStop = firstStoppedKey ? (stopIndex.byWorkspace.get(firstStoppedKey) ?? null) : null
  const effective = botChatEffectiveLive(chat, {
    chatStopped: chatStop !== null,
    stoppedWorktrees: stopIndex.byWorkspace,
    botHostId: stopIndex.hostId
  })
  const activeWorkers = chat.running
    ? chatRunningCount(
        { running: chat.running, runningTotal: chat.runningTotal ?? chat.running.length },
        stopIndex.byWorkspace,
        stopIndex.hostId
      )
    : 0
  const waitsOnBackgroundOnly =
    effective === 'working' &&
    chat.live === 'replying' &&
    chat.waitsOnBackground === true &&
    activeWorkers === 0
  return { chatStop, workerStop, effective, waitsOnBackgroundOnly }
}

/** "Waiting for you", "Replying", "Waiting on its background task" or "Working" while live; null while idle. */
function useBotChatStateLabel(chat: BotChatLiveSource, omitWaiting = false): string | null {
  const t = useTranslate()
  const stopIndex = useBotUsageLimitStopIndex()
  const { effective, waitsOnBackgroundOnly } = resolveChatStop(chat, stopIndex)
  if (effective === 'needs-you') {
    return omitWaiting ? null : t('bots.chats.waiting', 'Waiting for you')
  }
  if (effective === 'working') {
    if (waitsOnBackgroundOnly) {
      return t('bots.activity.waitsOnBackground', 'Waiting on its background task')
    }
    return chat.live === 'replying'
      ? t('bots.chats.replyingState', 'Replying')
      : t('sidebar.cardSlot.working', 'Working')
  }
  return null
}

/** A chat row's spoken name: title · kind · state, the kind skipped when the title already says it. */
export function useBotChatLabel(
  chat: Pick<BotChatTreeChat, 'origin' | 'homeOf'> & BotChatLiveSource,
  title: string,
  options?: { readonly omitWaiting?: boolean }
): string {
  const kind = useChatKindLabel(chat)
  const state = useBotChatStateLabel(chat, options?.omitWaiting)
  return [title, kind === title ? null : kind, state].filter(Boolean).join(' · ')
}

// A 1 px gap around the 7 px corner badge, which sits 3 px past the icon's edge.
const BADGE_CUTOUT: React.CSSProperties = {
  maskImage:
    'radial-gradient(circle at calc(100% - 0.5px) calc(100% - 0.5px), transparent 4.5px, #000 5px)'
}

/** A chat's glyph slot: its icon always, with a corner badge while live: the waiting dot while it or
 *  its workers/items wait on the owner, the spinner while it replies or runs workers, the monitor
 *  glyph while waiting only on a background task, or the stopped mark while quiet on a usage limit. */
export function BotChatStatusSlot({
  chat,
  className,
  iconClassName = 'size-3',
  stop = null,
  onClick
}: {
  chat: Pick<BotChatTreeChat, 'origin' | 'homeOf'> & BotChatLiveSource
  className?: string
  iconClassName?: string
  /** Stopped on its usage limit while quiet: the corner shows the stopped mark. */
  stop?: BotUsageLimitStop | null
  onClick?: (event: React.MouseEvent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const kind = useChatKindLabel(chat)
  const stopIndex = useBotUsageLimitStopIndex()
  const { chatStop, workerStop, effective, waitsOnBackgroundOnly } = resolveChatStop(
    chat,
    stopIndex,
    stop
  )
  const liveState = useBotChatStateLabel(chat)
  const activeStop = chatStop ?? workerStop
  const state =
    effective === 'stopped' && activeStop ? usageLimitStopTip(t, activeStop, intlLocale) : liveState
  // Another person's Home Chat draws a house, as the viewer's own does; unknown origins fall back to MessageSquare.
  const Icon = ORIGIN_ICONS[chat.homeOf ? 'home' : knownOrigin(chat.origin)]
  return (
    <StateIndicatorTooltip label={state ? `${kind} · ${state}` : kind}>
      {/* The row's label carries kind and state. */}
      <span
        aria-hidden
        className={cn('relative flex size-3 shrink-0 items-center justify-center', className)}
        onClick={onClick}
      >
        <span className={cn('relative shrink-0', iconClassName)}>
          <span className="block size-full" style={effective !== 'idle' ? BADGE_CUTOUT : undefined}>
            <Icon className="block size-full text-muted-foreground" />
          </span>
          {effective !== 'idle' ? (
            <span className="absolute -right-[3px] -bottom-[3px] flex size-[7px]">
              {effective === 'stopped' ? (
                <GaugeMaxIcon className="size-[8px] text-status-warning" strokeWidth={3} />
              ) : effective === 'working' ? (
                waitsOnBackgroundOnly ? (
                  <Activity className="size-[8px] text-agent-working-text" strokeWidth={3} />
                ) : (
                  <AgentWorkingSpinner size={7} />
                )
              ) : (
                <span className="block size-[7px] rounded-full bg-agent-question" />
              )}
            </span>
          ) : null}
        </span>
      </span>
    </StateIndicatorTooltip>
  )
}
