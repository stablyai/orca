import { Plus, SquarePen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isThreadHomeRequestOrGroup } from '#shared/folder-workspaces/thread-home'
import {
  showsThreadListOnly,
  startsNewWorkspaceByDefault
} from '#shared/settings/unified-sidebar-view'
import { openWorkspaceCreationComposerWithTourHandoff } from '../../contextual-tours/workspace-creation-tour-handoff'

/** The compose button beside Search: straight to the composer, which also starts bot chats and adds projects and hosts. */
export function UnifiedNewButton({
  inHeading = false
}: {
  /** The plus on the list's own heading; the product tour points at the one beside Search. */
  inHeading?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStoreKey('keybindings')
  const shortcut = formatOptionalPrimaryShortcutLabel('workspace.create', keybindings)
  const threadListOnly = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && showsThreadListOnly(settings)
  )
  const defaultStartsWorkspace = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && startsNewWorkspaceByDefault(settings)
  )
  // Someone who never made a workspace starts threads; the start page opens the same way.
  const hasNoGitWorkspaces = useAppStoreKey('worktreesByRepo', (worktreesByRepo) =>
    Object.values(worktreesByRepo).every((rows) =>
      rows.every((row) => row.isMainWorktree || row.isArchived)
    )
  )
  const hasNoFolderWorkspaces = useAppStoreKey('folderWorkspaces', (folders) =>
    folders.every(
      (folder) =>
        folder.isArchived ||
        folder.botOwner !== undefined ||
        folder.projectGroupId === 'bots' ||
        isThreadHomeRequestOrGroup(folder.projectGroupId)
    )
  )
  const hasNoWorkspaces = hasNoGitWorkspaces && hasNoFolderWorkspaces
  const startsWorkspace = !hasNoWorkspaces && (inHeading ? !threadListOnly : defaultStartsWorkspace)
  const label = !inHeading
    ? t('common.new', 'New')
    : threadListOnly
      ? t('threads.newChat', 'New chat')
      : hasNoWorkspaces
        ? t('threads.new', 'New thread')
        : t('auto.components.sidebar.SidebarHeader.92154beb7e', 'New workspace')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={inHeading ? 'ghost-muted' : 'ghost'}
          size="icon-xs"
          className={inHeading ? undefined : 'text-worktree-sidebar-foreground/88'}
          type="button"
          aria-label={label}
          data-workspace-board-preserve-open=""
          data-contextual-tour-target={inHeading ? undefined : 'workspace-create-control'}
          {...keepPaneFocusPressProps}
          onClick={() =>
            openWorkspaceCreationComposerWithTourHandoff(
              startsWorkspace ? { startsWorkspace: true } : undefined
            )
          }
        >
          {inHeading ? <Plus className="size-3" /> : <SquarePen className="size-3" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
        {shortcut ? <span className="ml-1.5 text-background/60">{shortcut}</span> : null}
      </TooltipContent>
    </Tooltip>
  )
}
