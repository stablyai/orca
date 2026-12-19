import { useMemo } from 'react'
import { Circle, House, Laptop, Loader2, Pause, Server, Unplug } from 'lucide-react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useBotHomeStatus } from './use-bot-home-status'
import { useBotGroups } from '@/lib/bot-group-list'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import { useNow } from '@/lib/window-activity/use-now'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostDown } from '@/lib/bot-host-views'
import { useBotPairedServerAsk } from '@/lib/bot-catalog'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { isAgentStatusFresh } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { formatAgentToolPreview } from '../../../../shared/agent-status/presentation/agent-row-tool-preview'
import { getAgentRowPrimaryText } from '../../../../shared/agent-status/presentation/agent-row-primary-text'
import { botGroupMemberChats } from '../../../../shared/bots/bot-group-status'
import { foldBotStatus } from '../../../../shared/bots/bot-row-status'
import type { Bot } from '../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotAvatar } from './BotAvatar'
import { BotHoverNeedsYou } from './BotHoverNeedsYou'
import { BotHoverLatestLine, botHostDownText, useBotRowLine } from './BotRowActivityLine'
import { useBotSoulDescription } from './bot-soul-description'
import { useBotHostLabel } from './use-bot-host-label'
import { BotHoverShareLine, useBotShareLine } from './sharing/BotShareMark'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

/** Shared row facts. The collapsed preview reads them only while the card is open. */
export function useBotRowDetails(
  bot: Bot,
  home: FolderWorkspace,
  options?: { readonly skipHostReads?: boolean }
) {
  const skipHostReads = options?.skipHostReads === true
  const workspaceId = folderWorkspaceKey(home.id)
  const activity = foldBotStatus(useBotHomeStatus(bot, workspaceId, { skipHostReads }), bot.paused)
  // A paired server's prompt waits in its Home chat: the row's dot says it needs the owner.
  const status = useBotPairedServerAsk(bot) && !bot.paused ? 'permission' : activity
  const hostLabel = useBotHostLabel(bot.hostId)
  const down = useBotHostDown(bot.hostId)
  const offline = down !== null
  const description = useBotSoulDescription(
    skipHostReads ? null : { bot, folderPath: home.folderPath }
  )
  const { line, limit, now } = useBotRowLine(bot, home, undefined, { skipHostReads })
  return { workspaceId, status, hostLabel, down, offline, description, line, limit, now }
}

export function BotHoverDetails({
  bot,
  details,
  showHostOnFocus,
  onOpenHome,
  windowKey = null
}: {
  bot: Bot
  details: ReturnType<typeof useBotRowDetails>
  showHostOnFocus: boolean
  onOpenHome: () => void
  /** Set for a popped-out bot marker row: renders feed-only state without starting host reads. */
  windowKey?: string | null
}): React.JSX.Element {
  const { workspaceId, status, hostLabel, down, description, line, now } = details
  const t = useTranslate()
  const shareLine = useBotShareLine(bot)
  const others = useBotOthersWorkScope(windowKey ? null : bot)
  const current = useWorktreeAgentRows(workspaceId).find(
    (row) => row.state === 'working' && !others.hasPane(row.paneKey)
  )
  const groups = useBotGroups(!windowKey)
  const groupPaneKeys = useMemo(
    () =>
      windowKey
        ? []
        : botGroupMemberChats(
            bot.id,
            groups.filter((group) => group.hostId === bot.hostId)
          ).map((chat) => chat.paneKey),
    [windowKey, bot.id, bot.hostId, groups]
  )
  const groupNow = useNow(60_000, !windowKey && !current && groupPaneKeys.length > 0)
  const groupCurrent = useAppStoreKeyWhen(
    !windowKey && !current && groupPaneKeys.length > 0,
    'agentStatusByPaneKey',
    (agentStatusByPaneKey) => {
      for (const paneKey of groupPaneKeys) {
        if (others.hasPane(paneKey)) {
          continue
        }
        const entry = agentStatusByPaneKey.get(paneKey)
        if (
          entry &&
          !entry.sessionBoundary &&
          entry.state === 'working' &&
          isAgentStatusFresh(entry, groupNow)
        ) {
          return entry
        }
      }
      return undefined
    },
    undefined
  )
  const action = current
    ? formatAgentToolPreview(current.entry, current.state) || getAgentRowPrimaryText(current.entry)
    : groupCurrent
      ? formatAgentToolPreview(groupCurrent, groupCurrent.state) ||
        getAgentRowPrimaryText(groupCurrent)
      : ''
  const liveStatus = status === 'permission' ? status : action ? 'working' : status
  const homeLabel = windowKey
    ? t('sidebar.windowMenu.showWindow', 'Show Window')
    : t('bots.hover.openHome', 'Open {{name}}’s Home', { name: bot.name })
  const state = down
    ? botHostDownText(t, down)
    : bot.paused
      ? t('bots.row.paused', 'Paused')
      : liveStatus === 'active'
        ? t('bots.row.idle', 'Idle')
        : (liveStatus === 'working' && action) || getWorktreeStatusLabel(liveStatus)
  const StatusIcon =
    down === 'connecting'
      ? Loader2
      : down
        ? Unplug
        : bot.paused
          ? Pause
          : liveStatus === 'active'
            ? Circle
            : null
  return (
    <div className="flex flex-col">
      <div className="flex items-start gap-2.5">
        <BotAvatar bot={bot} className="size-10 rounded-lg text-sm" />
        <div className="flex min-w-0 flex-1 flex-col gap-1 self-center">
          <div className="flex min-w-0 items-center gap-1.5">
            <BotHoverHostIcon
              hostId={bot.hostId}
              hostLabel={hostLabel}
              showOnFocus={showHostOnFocus}
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="min-w-0 truncate text-[13px] leading-4 font-semibold text-foreground">
                  {bot.name}
                </div>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-72 whitespace-pre-line">
                {description ? `${bot.name}\n${description}` : bot.name}
              </TooltipContent>
            </Tooltip>
            {windowKey ? <WindowMarkerBadge windowKey={windowKey} variant="icon" /> : null}
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
                {StatusIcon ? (
                  <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden>
                    <StatusIcon
                      className={
                        StatusIcon === Circle
                          ? 'size-2'
                          : StatusIcon === Loader2
                            ? 'size-3 animate-spin'
                            : 'size-3'
                      }
                    />
                  </span>
                ) : (
                  <StatusIndicator status={liveStatus} showTooltip={false} aria-hidden />
                )}
                <span className="min-w-0 truncate">{state}</span>
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-80 break-words">
              {state}
            </TooltipContent>
          </Tooltip>
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="-mt-0.5 -mr-1 shrink-0"
              aria-label={homeLabel}
              onClick={(event) => {
                event.stopPropagation()
                onOpenHome()
              }}
            >
              <House className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">{homeLabel}</TooltipContent>
        </Tooltip>
      </div>
      {shareLine ? <BotHoverShareLine line={shareLine} /> : null}
      {/* Needs you names its asks below, so the bare count line would repeat it. */}
      {line?.kind === 'needYouElsewhere' ? null : (
        <BotHoverLatestLine line={line} now={now} belowShareLine={shareLine !== null} />
      )}
      {down || bot.paused || windowKey ? null : (
        <BotHoverNeedsYou bot={bot} onReview={onOpenHome} />
      )}
    </div>
  )
}

function BotHoverHostIcon({
  hostId,
  hostLabel,
  showOnFocus
}: {
  hostId: ExecutionHostId
  hostLabel: string | null
  showOnFocus: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // A teammate's agent runs on its owner's computer.
  const shared = useSharedBotHostOf(hostId) !== null
  // A paired browser's local runtime is the server running Orca.
  const paired = hostId === LOCAL_EXECUTION_HOST_ID && isPairedWebClientWindow()
  const Icon = shared || (hostId === LOCAL_EXECUTION_HOST_ID && !paired) ? Laptop : Server
  const label = useAppStore((state) => {
    if (hostLabel) {
      return hostLabel
    }
    if (paired) {
      const environment = state.runtimeEnvironments?.[0]
      return environment && state.runtimeEnvironments?.length === 1
        ? selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(environment.id), { t })
        : t('bots.items.comment.thisServer', 'This server')
    }
    return selectExecutionHostDisplayLabel(state, hostId, { t })
  })
  return (
    <Tooltip key={showOnFocus ? 'focus' : 'hover'} defaultOpen={showOnFocus}>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={t('bots.row.runsOn', 'Runs on {{host}}', { host: label })}
          className="flex shrink-0 items-center text-muted-foreground"
        >
          <Icon className="size-3" aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-72 break-words">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
