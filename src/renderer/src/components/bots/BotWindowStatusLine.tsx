import React from 'react'
import { Loader2, Pause, Unplug } from 'lucide-react'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostDown } from '@/lib/bot-host-views'
import { cn } from '@/lib/class-names'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { botHostDownText } from './BotRowActivityLine'
import { useBotHostLabel } from './use-bot-host-label'
import { useBotNeedsYouCount, useBotNow } from './use-bot-now'

function OnlineBotWindowStatusLine({
  bot,
  hostSuffix
}: {
  bot: Bot
  hostSuffix: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const now = useBotNow(bot)
  const needsYou = useBotNeedsYouCount(bot, now)

  let icon: React.ReactNode
  let stateText: string
  let stateToneClass: string | undefined

  if (needsYou > 0) {
    icon = <StatusIndicator status="permission" showTooltip={false} />
    stateText = t('bots.panel.needYou', '{{count}} need you', {
      count: needsYou,
      defaultValue_one: '{{count}} needs you'
    })
    stateToneClass = 'text-status-warning-foreground'
  } else if (now.working > 0) {
    icon = <StatusIndicator status="working" showTooltip={false} />
    stateText = t('bots.panel.working', '{{count}} working', { count: now.working })
  } else {
    icon = <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/45" aria-hidden />
    stateText = t('bots.row.idle', 'Idle')
  }

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-2xs leading-4 text-muted-foreground">
      {icon}
      <span className={cn('truncate', stateToneClass)}>
        {hostSuffix ? `${stateText} · ${hostSuffix}` : stateText}
      </span>
    </div>
  )
}

/** Live status and host subtitle inside the bot window's sidebar header. */
export function BotWindowStatusLine({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const down = useBotHostDown(bot.hostId)
  const hostLabel = useBotHostLabel(bot.hostId)
  const sharedHost = useSharedBotHostOf(bot.hostId)
  const hostSuffix = sharedHost
    ? sharedHost.ownerName
      ? t('bots.share.sharedBy', 'Shared by {{name}}', { name: sharedHost.ownerName })
      : null
    : (hostLabel ??
      (bot.hostId === LOCAL_EXECUTION_HOST_ID
        ? t('sidebar.windowMenu.thisComputer', 'This computer')
        : null))

  if (down === 'connecting') {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-2xs leading-4 text-muted-foreground">
        <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
        <span className="truncate">{botHostDownText(t, down)}</span>
      </div>
    )
  }
  if (down !== null) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-2xs leading-4 text-muted-foreground">
        <Unplug className="size-3 shrink-0" aria-hidden />
        <span className="truncate" title={hostLabel ?? undefined}>
          {botHostDownText(t, down)}
        </span>
      </div>
    )
  }
  if (bot.paused) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-2xs leading-4 text-muted-foreground">
        <Pause className="size-3 shrink-0" aria-hidden />
        <span className="truncate">
          {hostLabel
            ? `${t('bots.row.paused', 'Paused')} · ${hostLabel}`
            : t('bots.row.paused', 'Paused')}
        </span>
      </div>
    )
  }
  return <OnlineBotWindowStatusLine bot={bot} hostSuffix={hostSuffix} />
}
