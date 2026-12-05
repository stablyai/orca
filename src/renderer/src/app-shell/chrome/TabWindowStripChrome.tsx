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
import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  currentWindowWorkspaceRef,
  focusWindowByKey,
  ownerWindowKeyOfWorkspace,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { hasCustomTitleBar } from './app-window-chrome'
import { RightSidebarToggle } from './RightSidebarToggle'
import {
  useMoveBackAction,
  useWorkspaceHeaderIdentity,
  WindowHeaderLeadingChrome
} from './single-workspace-window-chrome'

/** Start of a tab window's only bar: the top-left strip begins after the window controls. */
export function TabWindowStripLeading(): React.JSX.Element {
  const isFullScreen = useAppStore((s) => s.isFullScreen)
  return <WindowHeaderLeadingChrome isFullScreen={isFullScreen} />
}

/** End of a tab window's only bar: where its tabs came from, Move back, and window actions. */
export function TabWindowStripTrailing(): React.JSX.Element {
  const t = useTranslate()
  const { movingBack, moveBack } = useMoveBackAction()
  const snapshot = useWindowOwnershipSnapshot()
  const showRightSidebarToggle = useAppStore(
    (s) => canShowRightSidebarForView(s.activeView) && !s.rightSidebarOpen
  )
  const ref = currentWindowWorkspaceRef(snapshot)
  const { workspaceLabel } = useWorkspaceHeaderIdentity(
    ref?.workspaceKey ?? null,
    ref?.hostId ?? null
  )
  // Tabs return to whichever window owns the workspace now, not where they came from.
  const ownerKey = ref ? ownerWindowKeyOfWorkspace(ref.workspaceKey, ref.hostId, snapshot) : null
  const ownerLabel = ownerKey ? formatWindowLabel(ownerKey, snapshot, t) : null
  const moveBackLabel =
    ownerKey === MAIN_WINDOW_KEY
      ? t('window.workspaceHeader.moveBackToMain', 'Move back to main window')
      : ownerLabel
        ? t('window.tabHeader.moveBackTo', 'Move back to {{window}}', { window: ownerLabel })
        : t('window.workspaceHeader.moveBack', 'Move back')

  return (
    <div
      className="flex shrink-0 items-center gap-1.5 pl-2 pr-1.5"
      data-terminal-focus-release-surface="true"
      data-testid="tab-window-header"
    >
      {workspaceLabel ? (
        <span
          className="max-w-40 truncate text-xs text-tab-inactive-foreground"
          data-testid="tab-window-origin"
        >
          {t('window.tabHeader.from', 'from {{name}}', { name: workspaceLabel })}
        </span>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="strip-pill"
            size="strip-pill"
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
            variant="strip-icon"
            size="strip-icon"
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

      {showRightSidebarToggle ? <RightSidebarToggle /> : null}
      {hasCustomTitleBar ? <div className="window-controls-titlebar-spacer" /> : null}
    </div>
  )
}
