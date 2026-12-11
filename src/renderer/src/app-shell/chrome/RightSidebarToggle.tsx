import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useShortcutLabel } from '../../lib/keyboard/useShortcutLabel'
import { useAppStore } from '../../store'
import { useBotForWorkspace } from '../../components/bots/bot-workspace'
import { useBotRightSidebarBadgeStore } from '../../components/right-sidebar/activity-bar/bot-right-sidebar-badge-store'
import { BotRightSidebarBadgeSyncHost } from '../../components/right-sidebar/activity-bar/lazy-bot-right-sidebar-badge-sync'

export function RightSidebarToggle(): React.JSX.Element {
  const t = useTranslate()
  const toggleRightSidebar = useAppStore((s) => s.toggleRightSidebar)
  const rightSidebarShortcutLabel = useShortcutLabel('sidebar.right.toggle')
  const open = useAppStore((s) => s.rightSidebarOpen)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const bot = useBotForWorkspace(activeWorktreeId)
  // A bot page's closed panel badges what needs the owner (the open panel's Activity tab counts it); it never opens by itself.
  const closedBotWorkspaceKey = !open && bot !== null ? activeWorktreeId : null
  const needsYou = useBotRightSidebarBadgeStore((s) =>
    closedBotWorkspaceKey !== null && s.workspaceKey === closedBotWorkspaceKey ? s.needsYou : 0
  )
  const needsYouLabel =
    needsYou > 0
      ? t('bots.panel.showNeedYou', 'Show panel · {{count}} need you', {
          count: needsYou,
          defaultValue_one: 'Show panel · {{count}} needs you'
        })
      : null
  return (
    <>
      <BotRightSidebarBadgeSyncHost workspaceKey={closedBotWorkspaceKey} />
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            className="sidebar-toggle relative mr-2"
            onClick={toggleRightSidebar}
            {...keepPaneFocusPressProps}
            aria-label={needsYouLabel ?? t('auto.App.9e0b441a91', 'Toggle right sidebar')}
          >
            <SidebarToggleIcon side="right" size={16} />
            {needsYouLabel ? (
              <span
                aria-hidden
                className="absolute -right-0.5 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-agent-question px-1 text-3xs font-semibold leading-none text-white tabular-nums ring-2 ring-background"
              >
                {needsYou}
              </span>
            ) : null}
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {needsYouLabel ??
            t('auto.App.c184e056de', 'Toggle right sidebar ({{value0}})', {
              value0: rightSidebarShortcutLabel
            })}
        </TooltipContent>
      </Tooltip>
    </>
  )
}
