import React, { useCallback, useEffect, useRef, useState } from 'react'
import { FolderPlus, Plus, X } from 'lucide-react'
import { selectAppRailAutoHide } from '@/components/app-rail/app-rail-layout'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useTranslate } from '@/i18n/use-translate'
import { openWorkspaceCreationComposerWithTourHandoff } from '../../contextual-tours/workspace-creation-tour-handoff'
import {
  openProjectWindowCreateComposer,
  openWorkspaceWindowCreateComposer
} from '@/lib/workspace/creation/project-window-create-target'
import type { AddRepoDialogEntryRequest } from '../project-admission/dialog/add-repo-dialog-types'
import { AddProjectMenu } from '../project-admission/menu/AddProjectMenu'
import SidebarWorkspaceOptionsMenu from '../worktree-list/controls/SidebarWorkspaceOptionsMenu'
import { useLauncherIntro } from '../unified-intro/launcher-intro'
import { UnifiedNewButton } from './UnifiedNewButton'
import { SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS } from '../sidebar-header-reveal'
import { appStoreActions } from '@/store/actions'

function CloseActivityButton(): React.JSX.Element | null {
  const t = useTranslate()
  const autoHide = useAppStoreFields(
    ['settings', 'appRailIntroStage', 'appRailPreview'],
    selectAppRailAutoHide
  )
  if (!autoHide) {
    return null
  }
  const label = t('dashboard.sidebar.closeActivity', 'Turn off activity view')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={label}
          onClick={() => appStoreActions.setSidebarBody('workspaces')}
        >
          <X className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function AddProjectButton({
  preserveWorkspaceBoardOpen,
  onMenuOpenChange,
  compactIcon = false
}: {
  preserveWorkspaceBoardOpen: boolean
  onMenuOpenChange?: (open: boolean) => void
  compactIcon?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const openModal = appStoreActions.openModal
  const label = t('auto.components.sidebar.SidebarHeader.addProject', 'Add project')
  const handleOpenEntryRequest = useCallback(
    (entryRequest: AddRepoDialogEntryRequest) => {
      openModal('add-repo', { entryRequest })
    },
    [openModal]
  )

  return (
    <AddProjectMenu
      side="bottom"
      align="start"
      tooltipLabel={label}
      tooltipSide="bottom"
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
      onOpenChange={onMenuOpenChange}
      onOpenEntryRequest={handleOpenEntryRequest}
    >
      <Button
        variant="ghost-muted"
        size="icon-xs"
        type="button"
        aria-label={label}
        data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      >
        <FolderPlus className="size-3.5" strokeWidth={compactIcon ? 2 : 2.25} />
      </Button>
    </AddProjectMenu>
  )
}

function NewWorkspaceButton({
  preserveWorkspaceBoardOpen,
  projectScoped = false,
  windowScoped = false
}: {
  preserveWorkspaceBoardOpen: boolean
  projectScoped?: boolean
  windowScoped?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStoreKey('keybindings')
  // Show the primary create shortcut so aliases do not crowd the tooltip.
  const shortcutLabel = formatOptionalPrimaryShortcutLabel('workspace.create', keybindings)
  const label = t('auto.components.sidebar.SidebarHeader.92154beb7e', 'New workspace')

  const pressedFromPage = useRef(false)
  const handleCreateWorkspace = useCallback(
    (event: React.MouseEvent) => {
      const restoreBrowserFocus = event.detail > 0 && pressedFromPage.current
      if (projectScoped && openProjectWindowCreateComposer('sidebar', restoreBrowserFocus)) {
        return
      }
      if (windowScoped && openWorkspaceWindowCreateComposer('sidebar', restoreBrowserFocus)) {
        return
      }
      openWorkspaceCreationComposerWithTourHandoff({ restoreBrowserFocus })
    },
    [projectScoped, windowScoped]
  )

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          type="button"
          aria-label={label}
          data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
          data-contextual-tour-target="workspace-create-control"
          {...keepPaneFocusPressProps}
          onPointerDown={() => {
            // Electron can blur the guest to the body before the button takes focus.
            const active = document.activeElement
            pressedFromPage.current = active === document.body || active?.tagName === 'WEBVIEW'
          }}
          onClick={handleCreateWorkspace}
        >
          <Plus className="size-3.5" strokeWidth={2.25} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
        {shortcutLabel ? <span className="ml-1.5 text-background/60">{shortcutLabel}</span> : null}
      </TooltipContent>
    </Tooltip>
  )
}

export function SidebarHeaderActions({
  onWorkspaceBoardMenuOpenChange,
  inboxShowing = false,
  activityOptionsTarget,
  projectScoped = false,
  windowScoped = false,
  agentsViewActive = false,
  activityBell,
  createInSearchRow = false,
  threadListOnly = false,
  folded = false
}: {
  onWorkspaceBoardMenuOpenChange: (open: boolean) => void
  /** Rail on with Activity open: the header is Activity's alone, so the project controls leave. */
  inboxShowing?: boolean
  activityOptionsTarget?: React.Ref<HTMLDivElement>
  projectScoped?: boolean
  windowScoped?: boolean
  agentsViewActive?: boolean
  activityBell?: React.ReactNode
  /** Unified sidebar: one plus on the heading and one beside Search, in place of this section's own. */
  createInSearchRow?: boolean
  threadListOnly?: boolean
  folded?: boolean
}): React.JSX.Element {
  const hideAddProject = projectScoped || windowScoped || (createInSearchRow && threadListOnly)
  const openMenusRef = useRef({ options: false, addProject: false })
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [addProjectOpen, setAddProjectOpen] = useState(false)
  const keptHintOpen = useAppStoreKey('worktreeCardsIntroKeptHintOpen')
  const introducing = useLauncherIntro((state) => state.open || state.outro)
  const updateMenuOpen = useCallback(
    (menu: 'options' | 'addProject', open: boolean) => {
      openMenusRef.current[menu] = open
      if (menu === 'options') {
        setOptionsOpen(open)
      } else {
        setAddProjectOpen(open)
      }
      onWorkspaceBoardMenuOpenChange(
        openMenusRef.current.options || openMenusRef.current.addProject
      )
    },
    [onWorkspaceBoardMenuOpenChange]
  )
  // Menus unmounted while open never report their close, which would leave the board ignoring Escape.
  useEffect(() => {
    const openMenus = openMenusRef.current
    return () => {
      if (openMenus.options || openMenus.addProject) {
        onWorkspaceBoardMenuOpenChange(false)
      }
    }
  }, [onWorkspaceBoardMenuOpenChange])

  const actionsPinned = optionsOpen || addProjectOpen || keptHintOpen || introducing
  const reveal = cn(
    SIDEBAR_HEADER_REVEAL_ON_HOVER_CLASS,
    'can-hover:group-has-[:focus-visible]/sidebar-header:opacity-100',
    actionsPinned && 'can-hover:opacity-100'
  )
  return (
    <div
      // The unified headings share the Bots heading's spacing, so their icons line up.
      className={cn('flex shrink-0 items-center', createInSearchRow ? 'gap-1' : 'gap-0.5')}
      data-sidebar-header-actions=""
      data-sidebar-actions-open={actionsPinned || undefined}
    >
      {createInSearchRow && !inboxShowing && !hideAddProject && !agentsViewActive ? (
        <div className={cn('flex shrink-0 items-center', reveal)}>
          <AddProjectButton
            preserveWorkspaceBoardOpen
            compactIcon
            onMenuOpenChange={(open) => updateMenuOpen('addProject', open)}
          />
        </div>
      ) : null}
      <div
        ref={activityOptionsTarget}
        // The inbox adds Mark all read beside its options, so its slot grows with them.
        className={
          inboxShowing
            ? 'flex h-6 shrink-0 items-center gap-1'
            : cn(
                'flex size-6 shrink-0 items-center',
                createInSearchRow ? (folded ? reveal : 'empty:hidden') : reveal
              )
        }
      >
        {agentsViewActive ? null : (
          <SidebarWorkspaceOptionsMenu
            preserveWorkspaceBoardOpen
            onMenuOpenChange={(open) => updateMenuOpen('options', open)}
          />
        )}
      </div>
      {createInSearchRow && !inboxShowing ? <UnifiedNewButton inHeading /> : null}
      {inboxShowing ? (
        <CloseActivityButton />
      ) : (
        <>
          {createInSearchRow || hideAddProject || agentsViewActive ? null : (
            <div className={cn('flex shrink-0 items-center', reveal)}>
              <AddProjectButton
                preserveWorkspaceBoardOpen
                onMenuOpenChange={(open) => updateMenuOpen('addProject', open)}
              />
            </div>
          )}
          {createInSearchRow ? null : (
            <div className="relative -mr-2 flex shrink-0 items-center gap-0.5 bg-worktree-sidebar pr-2">
              {activityBell}
              <NewWorkspaceButton
                preserveWorkspaceBoardOpen
                projectScoped={projectScoped}
                windowScoped={windowScoped}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}
