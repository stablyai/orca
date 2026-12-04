import { ArrowLeft, MoreHorizontal, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  currentWindowWorkspaceRef,
  focusWindowByKey,
  ownerWindowKeyOfWorkspace,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import { hasCustomTitleBar } from './app-window-chrome'
import { RightSidebarToggle } from './RightSidebarToggle'
import {
  useMoveBackAction,
  useWorkspaceHeaderIdentity,
  WindowHeaderLeadingChrome
} from './single-workspace-window-chrome'
import type { AppChromeLayout } from './use-app-chrome-layout'

/** Compact header for a popped-out tab window: where its tabs came from, and Move back to that window. */
export function TabWindowHeader({ layout }: { layout: AppChromeLayout }): React.JSX.Element {
  const t = useTranslate()
  const { movingBack, moveBack } = useMoveBackAction()
  const snapshot = useWindowOwnershipSnapshot()
  const ref = currentWindowWorkspaceRef(snapshot)
  const { workspaceLabel } = useWorkspaceHeaderIdentity(
    ref?.workspaceKey ?? null,
    ref?.hostId ?? null
  )
  // Tabs return to whichever window owns the workspace now, not where they came from.
  const ownerKey = ref ? ownerWindowKeyOfWorkspace(ref.workspaceKey, ref.hostId, snapshot) : null
  const ownerLabel = ownerKey ? formatWindowLabel(ownerKey, snapshot, t) : null
  const moveBackLabel = ownerLabel
    ? t('window.tabHeader.moveBackTo', 'Move back to {{window}}', { window: ownerLabel })
    : t('window.workspaceHeader.moveBack', 'Move back')

  return (
    <header className="titlebar w-full shrink-0 pr-2" data-testid="tab-window-header">
      <div className="flex h-full min-w-0 flex-1 items-center gap-2">
        <WindowHeaderLeadingChrome isFullScreen={layout.isFullScreen} />
        {workspaceLabel ? (
          <span className="truncate text-xs text-muted-foreground" data-testid="tab-window-origin">
            {t('window.tabHeader.from', 'from {{name}}', { name: workspaceLabel })}
          </span>
        ) : null}
        <div className="flex-1 min-w-4" />
      </div>

      <div className="titlebar-no-drag flex shrink-0 items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="xs"
              disabled={movingBack || !ref}
              onClick={moveBack}
              data-testid="tab-window-move-back"
              {...keepPaneFocusPressProps}
            >
              <ArrowLeft className="size-3" aria-hidden />
              <span>{t('window.workspaceHeader.moveBack', 'Move back')}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {moveBackLabel}
          </TooltipContent>
        </Tooltip>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('window.workspaceHeader.moreActions', 'Window actions')}
              data-testid="tab-window-more-menu"
              {...keepPaneFocusPressProps}
            >
              <MoreHorizontal className="size-3.5" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={6}>
            <DropdownMenuItem disabled={movingBack || !ref} onSelect={moveBack}>
              <ArrowLeft className="size-3.5" aria-hidden />
              {moveBackLabel}
            </DropdownMenuItem>
            {ownerKey && ownerLabel ? (
              <DropdownMenuItem
                onSelect={() => {
                  void focusWindowByKey(ownerKey)
                }}
              >
                {t('window.tabHeader.showWindow', 'Show {{window}}', { window: ownerLabel })}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                window.api.ui.openSettings()
              }}
            >
              <Settings className="size-3.5" aria-hidden />
              {t('menu.settings', 'Settings')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {layout.showRightSidebarControls && !layout.rightSidebarOpen ? (
          <RightSidebarToggle />
        ) : null}
        {hasCustomTitleBar ? <div className="window-controls-titlebar-spacer" /> : null}
      </div>
    </header>
  )
}
