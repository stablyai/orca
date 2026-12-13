import { memo } from 'react'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useShortcutLabel } from '../../lib/keyboard/useShortcutLabel'
import { useAppStore } from '../../store'
import { useBotForWorkspace } from '../../components/bots/bot-workspace'
import { useBotNeedsYouCount, useBotNow } from '../../components/bots/use-bot-now'
import { selectVmBuildSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { appStoreActions } from '@/store/actions'

export const RightSidebarToggle = memo(function RightSidebarToggle(): React.JSX.Element {
  const t = useTranslate()
  const toggleRightSidebar = appStoreActions.toggleRightSidebar
  const rightSidebarShortcutLabel = useShortcutLabel('sidebar.right.toggle')
  const open = useAppStore((s) => s.rightSidebarOpen)
  // A build sheet keeps the sidebar closed (it has no workspace to show yet), so say why instead of doing nothing.
  const building = useAppStore(selectVmBuildSurfaceShown)
  const bot = useBotForWorkspace(useAppStore((s) => s.activeWorktreeId))
  // A bot page's closed panel badges what needs the owner (the open panel's Activity tab counts it); it never opens by itself.
  const shown = open ? null : bot
  const needsYou = useBotNeedsYouCount(shown, useBotNow(shown))
  const needsYouLabel =
    needsYou > 0
      ? t('bots.panel.showNeedYou', 'Show panel · {{count}} need you', {
          count: needsYou,
          defaultValue_one: 'Show panel · {{count}} needs you'
        })
      : null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          className="sidebar-toggle relative mr-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          onClick={building ? undefined : toggleRightSidebar}
          aria-disabled={building || undefined}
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
        {building
          ? t(
              'auto.app.shell.TitlebarMainStrip.sidebarAfterBuild',
              'Available when the workspace is ready'
            )
          : (needsYouLabel ??
            t('auto.App.c184e056de', 'Toggle right sidebar ({{value0}})', {
              value0: rightSidebarShortcutLabel
            }))}
      </TooltipContent>
    </Tooltip>
  )
})
