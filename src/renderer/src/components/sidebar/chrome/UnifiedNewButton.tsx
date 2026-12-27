import { SquarePen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { openWorkspaceCreationComposerWithTourHandoff } from '../../contextual-tours/workspace-creation-tour-handoff'

/** The compose button beside Search: straight to the composer, which also adds projects and hosts. */
export function UnifiedNewButton(): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStoreKey('keybindings')
  const shortcut = formatOptionalPrimaryShortcutLabel('workspace.create', keybindings)
  const threadListOnly = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && showsThreadListOnly(settings)
  )
  // Someone who never made a workspace starts threads; the start page opens the same way.
  const hasNoWorkspaces = useAppStoreKey('worktreesByRepo', (worktreesByRepo) =>
    Object.values(worktreesByRepo).every((rows) =>
      rows.every((row) => row.isMainWorktree || row.isArchived)
    )
  )
  const label = threadListOnly
    ? t('threads.newChat', 'New chat')
    : hasNoWorkspaces
      ? t('threads.new', 'New thread')
      : t('auto.components.sidebar.SidebarHeader.92154beb7e', 'New workspace')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          type="button"
          aria-label={label}
          data-workspace-board-preserve-open=""
          data-contextual-tour-target="workspace-create-control"
          {...keepPaneFocusPressProps}
          onClick={openWorkspaceCreationComposerWithTourHandoff}
        >
          <SquarePen className="size-3.5" strokeWidth={2.25} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
        {shortcut ? <span className="ml-1.5 text-background/60">{shortcut}</span> : null}
      </TooltipContent>
    </Tooltip>
  )
}
