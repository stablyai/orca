import React, { useCallback, useSyncExternalStore } from 'react'
import { Loader2, Unplug } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  readBotHostListed,
  readBotHostListFailed,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { readBotHostDown, type BotHostDown } from '@/lib/bot-host-views'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { BotWindowClaim } from '../../../../../../shared/window-ownership/window-claims'
import { botHostDownText } from '../../BotRowActivityLine'
import { BOT_SIDEBAR_ROW_CLASS_NAME } from '../../BotSidebarRow'

export function BotWindowOfflineStrip({
  down,
  botName
}: {
  down: Exclude<BotHostDown, null>
  /** Unknown until its computer's bots are listed. */
  botName: string | undefined
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      data-bot-window-offline-strip=""
      className="mx-2 mb-1.5 flex shrink-0 items-center gap-2 rounded-md border border-worktree-sidebar-border/80 bg-worktree-sidebar-foreground/4 px-2.5 py-1.5 text-2xs text-muted-foreground"
    >
      {down === 'connecting' ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
      ) : (
        <Unplug className="size-3.5 shrink-0" aria-hidden />
      )}
      <span className="min-w-0 flex-1 leading-4">
        {down === 'connecting' || (down === 'full' && !botName)
          ? botHostDownText(t, down)
          : down === 'full'
            ? t(
                'sidebar.botWindow.hostFullNotice',
                '{{bot}}’s computer has reached its connection limit. Orca will keep trying.',
                { bot: botName }
              )
            : t(
                'sidebar.botWindow.offlineNotice',
                'Host is offline. Actions are unavailable until it reconnects.'
              )}
      </span>
    </div>
  )
}

type UnresolvedBotHostStatus = 'loading' | Exclude<BotHostDown, null> | 'missing'

function readUnresolvedBotHostStatus(hostId: ExecutionHostId): UnresolvedBotHostStatus {
  const down = readBotHostDown(hostId)
  if (down !== null) {
    return down
  }
  if (readBotHostListed(hostId) || readBotHostListFailed(hostId)) {
    return 'missing'
  }
  return 'loading'
}

export function useUnresolvedBotHostStatus(hostId: ExecutionHostId): UnresolvedBotHostStatus {
  const read = useCallback(() => readUnresolvedBotHostStatus(hostId), [hostId])
  return useSyncExternalStore(subscribeToBotChanges, read, read)
}

export function BotWindowUnresolvedBotRow({
  claim,
  bot
}: {
  claim: BotWindowClaim
  bot: Bot | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const status = useUnresolvedBotHostStatus(claim.hostId)
  // While the host's bot list is still loading, show nothing rather than a false offline row.
  if (status === 'loading') {
    return null
  }
  const statusText =
    status === 'missing' ? t('bots.offline', 'Offline') : botHostDownText(t, status)
  return (
    <div
      role="status"
      data-bot-window-unresolved-bot={claim.botId}
      data-bot-window-offline="true"
      className={cn(BOT_SIDEBAR_ROW_CLASS_NAME, 'cursor-default opacity-60')}
    >
      <span className="mr-2 flex size-8 shrink-0 items-center justify-center rounded-md bg-worktree-sidebar-foreground/6 text-muted-foreground">
        {status === 'connecting' ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : (
          <Unplug className="size-4" aria-hidden />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="truncate text-[13px] leading-5 font-medium text-muted-foreground">
          {bot?.name ?? t('sidebar.botWindow.offlineBot', 'Offline bot')}
        </span>
        <span className="truncate text-2xs leading-4 text-muted-foreground">{statusText}</span>
      </div>
    </div>
  )
}
