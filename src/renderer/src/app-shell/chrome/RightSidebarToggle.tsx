import { memo, useCallback, useState } from 'react'
import { RightSidebar } from '@/components/right-sidebar/right-sidebar-preload'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { useTranslate } from '@/i18n/use-translate'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useShortcutLabel } from '../../lib/keyboard/useShortcutLabel'
import { useAppStore } from '../../store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectRightSidebarOwnerWorktreeId } from '../../lib/workspace/creation/worktree-creation-surface'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { LazyBotNowProbe } from '../../components/bots/needs-you/LazyBotNowProbe'
import type { BotNowCounts } from '../../components/bots/needs-you/BotNowProbe'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { appStoreActions } from '@/store/actions'
import { useRightSidebarOnTop } from '@/components/right-sidebar/layout/right-sidebar-placement'

export const RightSidebarToggle = memo(function RightSidebarToggle(): React.JSX.Element {
  const t = useTranslate()
  const toggleRightSidebar = appStoreActions.toggleRightSidebar
  const rightSidebarShortcutLabel = useShortcutLabel('sidebar.right.toggle')
  const open = useAppStoreKey('rightSidebarOpen')
  const bot = useBotForWorkspace(useAppStore(selectRightSidebarOwnerWorktreeId))
  const onTop = useRightSidebarOnTop()
  // A bot page's closed panel badges what needs the owner (the open panel's Activity tab counts it); it never opens by itself.
  const shown = open ? null : bot
  const [counted, setCounted] = useState<{ key: string; needsYou: number } | null>(null)
  const onCounts = useCallback((countedBot: Bot, counts: BotNowCounts) => {
    setCounted({ key: botRefKey(countedBot), needsYou: counts.needsYou })
  }, [])
  const needsYou = shown && counted?.key === botRefKey(shown) ? counted.needsYou : 0
  const needsYouLabel =
    needsYou > 0
      ? t('bots.panel.showNeedYou', 'Show panel · {{count}} need you', {
          count: needsYou,
          defaultValue_one: 'Show panel · {{count}} needs you'
        })
      : null
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            className="sidebar-toggle relative mr-2"
            onClick={toggleRightSidebar}
            onPointerEnter={RightSidebar.preload}
            onFocus={RightSidebar.preload}
            {...keepPaneFocusPressProps}
            aria-label={needsYouLabel ?? t('auto.App.9e0b441a91', 'Toggle right sidebar')}
          >
            <SidebarToggleIcon side={onTop ? 'top' : 'right'} size={16} />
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
      {shown ? <LazyBotNowProbe bot={shown} onCounts={onCounts} /> : null}
    </>
  )
})
