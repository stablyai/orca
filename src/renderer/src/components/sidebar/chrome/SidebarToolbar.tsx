import React from 'react'
import { Kanban } from 'lucide-react'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { ScrollToCurrentWorkspaceToolbarButton } from '../worktree-list/navigation/ScrollToCurrentWorkspaceToolbarButton'
import { SidebarSettingsHelpMenu } from './SidebarSettingsHelpMenu'
import { selectAppRailVisible } from '@/components/app-rail/app-rail-layout'
import { UsageRingStrip } from '@/components/usage-indicators/UsageRingStrip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'

type WorkspaceBoardButtonProps = {
  workspaceBoardOpen: boolean
  workspaceBoardDragPreviewOpen?: boolean
  onWorkspaceBoardToggle: () => void
}

type SidebarToolbarProps = WorkspaceBoardButtonProps & {
  /** False for profiles first loaded after the board was retired for new users. */
  workspaceBoardAvailable?: boolean
  projectScoped?: boolean
}

const SidebarToolbar = React.memo(function SidebarToolbar({
  workspaceBoardAvailable = true,
  projectScoped = false,
  ...boardProps
}: SidebarToolbarProps) {
  // Subscribe across this memo boundary so asynchronously applied locale changes relabel the toolbar and its children.
  useUiLanguageRevision()
  // The rail owns Settings, Help, Reveal current and the Workspace board toggle when it is on,
  // so the footer row has nothing left (and no empty bordered strip).
  const appRailVisible = useAppStore(selectAppRailVisible)
  if (appRailVisible) {
    return null
  }
  return (
    <div className="mt-auto shrink-0">
      {!projectScoped ? <UsageRingStrip orientation="horizontal" /> : null}
      <div className="flex items-center justify-between border-t border-worktree-sidebar-border px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1">
          <SidebarSettingsHelpMenu projectScoped={projectScoped} />
        </div>
        <div className="flex items-center gap-1">
          <ScrollToCurrentWorkspaceToolbarButton />
          {workspaceBoardAvailable && !projectScoped ? (
            <WorkspaceBoardToolbarButton {...boardProps} />
          ) : null}
        </div>
      </div>
    </div>
  )
})

function WorkspaceBoardToolbarButton({
  workspaceBoardOpen,
  workspaceBoardDragPreviewOpen = false,
  onWorkspaceBoardToggle
}: WorkspaceBoardButtonProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={
            workspaceBoardOpen || workspaceBoardDragPreviewOpen ? 'secondary' : 'ghost-muted'
          }
          size="icon-xs"
          type="button"
          aria-label={t('auto.components.sidebar.SidebarToolbar.49f62c5665', 'Workspace board')}
          aria-pressed={workspaceBoardOpen}
          data-workspace-board-trigger=""
          data-workspace-board-preview={workspaceBoardDragPreviewOpen ? 'true' : undefined}
          onClick={onWorkspaceBoardToggle}
        >
          <Kanban className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {workspaceBoardOpen
          ? t('auto.components.sidebar.SidebarToolbar.a30e34eb5c', 'Close workspace board')
          : t('auto.components.sidebar.SidebarToolbar.49f62c5665', 'Workspace board')}
      </TooltipContent>
    </Tooltip>
  )
}

export default SidebarToolbar
