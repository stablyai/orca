import { Circle, Eye, House, Laptop, Loader2, Pause, Server, Unplug } from 'lucide-react'
import { useNow } from '@/lib/window-activity/use-now'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import { isViewOnlyBotRow } from '@/lib/shared-bot-placeholder'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostDown } from '@/lib/bot-host-views'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { formatAgentToolPreview } from '../../../../../../shared/agent-status/presentation/agent-row-tool-preview'
import { getAgentRowPrimaryText } from '../../../../../../shared/agent-status/presentation/agent-row-primary-text'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { sharedBotOwnerLeftText } from '@/components/native-chat/host-access/use-native-chat-host-outage-notice'
import { BotAvatar } from '../../avatars/BotAvatar'
import { BotHoverNeedsYou } from '../../needs-you/BotHoverNeedsYou'
import { BotHoverLatestLine, botHostDownText, useBotRowLine } from './BotRowActivityLine'
import { useBotSoulDescription } from '../../settings-view/bot-soul-description'
import { useBotHostLabel } from '../../hosts/use-bot-host-label'
import { BotHoverShareLine, useBotShareLine } from '../../sharing/BotShareMark'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

/** Shared row facts. The collapsed preview reads them only while the card is open. */
export function useBotRowDetails(
  bot: Bot,
  home: FolderWorkspace,
  options?: Omit<NonNullable<Parameters<typeof useBotRowLine>[3]>, 'skipIdleTicks'>
) {
  const skipHostReads = options?.skipHostReads === true
  const workspaceId = folderWorkspaceKey(home.id)
  const hostLabel = useBotHostLabel(bot.hostId)
  const down = useBotHostDown(bot.hostId)
  const offline = down !== null
  const description = useBotSoulDescription({ bot, folderPath: home.folderPath }, skipHostReads)
  const activity = useBotRowLine(bot, home, undefined, {
    ...options,
    skipIdleTicks: true
  })
  return { workspaceId, hostLabel, down, offline, description, ...activity }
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
  const { workspaceId, status, hostLabel, down, description, line } = details
  const now = useNow(60_000)
  const t = useTranslate()
  const shareLine = useBotShareLine(bot)
  // This person may only view it: its host answers nothing of its work, and it has no Home.
  const viewOnly = isViewOnlyBotRow(bot)
  const others = useBotOthersWorkScope(windowKey || viewOnly ? null : bot)
  const current = useWorktreeAgentRows(workspaceId).find(
    (row) => row.state === 'working' && !others.hasPane(row.paneKey)
  )
  const action = current
    ? formatAgentToolPreview(current.entry, current.state) || getAgentRowPrimaryText(current.entry)
    : ''
  const liveStatus = status === 'permission' ? status : action ? 'working' : status
  const homeLabel = windowKey
    ? t('sidebar.windowMenu.showWindow', 'Show Window')
    : t('bots.hover.openHome', 'Open {{name}}’s Home', { name: bot.name })
  const ownerLeft = useSharedBotHostOf(bot.hostId)?.ownerLeft
  const state = ownerLeft
    ? sharedBotOwnerLeftText(t, ownerLeft)
    : down
      ? botHostDownText(t, down)
      : bot.paused
        ? t('bots.row.paused', 'Paused')
        : viewOnly
          ? t('bots.viewOnly.label', 'View only')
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
          : viewOnly
            ? Eye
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
                <span className={ownerLeft ? 'min-w-0 break-words' : 'min-w-0 truncate'}>
                  {state}
                </span>
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-80 break-words">
              {state}
            </TooltipContent>
          </Tooltip>
        </div>
        {viewOnly ? null : (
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
        )}
      </div>
      {shareLine ? <BotHoverShareLine line={shareLine} /> : null}
      {/* Needs you names its asks below, so the bare count line would repeat it. */}
      {line?.kind === 'needYouElsewhere' ? null : (
        <BotHoverLatestLine line={line} now={now} belowShareLine={shareLine !== null} />
      )}
      {down || bot.paused || windowKey || viewOnly ? null : (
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
