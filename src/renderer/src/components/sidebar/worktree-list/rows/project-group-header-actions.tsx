import React, { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { Ellipsis, Plus } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import {
  DropdownMenuPointAnchor,
  type MenuAnchorPoint
} from '@/components/ui/dropdown-menu-point-anchor'
import { cn } from '@/lib/class-names'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useTranslate } from '@/i18n/use-translate'
import { getFolderWorkspacePathStatusDescription } from '@/lib/workspace/paths/folder-workspace-path-status'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { FolderWorkspacePathStatus } from '../../../../../../shared/folder-workspaces/folder-workspace-path-status'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isEventTargetInsideCurrentTarget } from '../../workspace-card/controller/worktree-card-dom-events'
import { orderHoldListOf } from '../listing/use-order-hold'
import { REPO_HEADER_ACTION_BUTTON_CLASS } from './repo-header-action-button-class'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'

const LazyProjectGroupHeaderMenuContent = lazyWithRetry(
  () =>
    import('./ProjectGroupHeaderMenuContent').then((module) => ({
      default: module.ProjectGroupHeaderMenuContent
    })),
  { reloadKey: 'project-group-header-menu-content' }
)

type ProjectGroupHeaderMenuProps = {
  groupId: string
  /** Owner host of the group row, so rename/delete route to the host that holds it. */
  hostId?: ExecutionHostId
  label: string
  projectGroup: ProjectGroup | null
  onRefreshProjectGroup?: (projectGroup: ProjectGroup) => void
  onCollapseProjectGroup?: (groupKey: string) => void
  onRename: (groupId: string, currentName: string, hostId?: ExecutionHostId) => void
  onDelete: (groupId: string, groupName: string, hostId?: ExecutionHostId) => void
}

type ProjectGroupHeaderMenuContextValue = {
  readonly buttonMenuOpen: boolean
  readonly onButtonOpenChange: (open: boolean) => void
}

const ProjectGroupHeaderMenuContext = createContext<ProjectGroupHeaderMenuContextValue | null>(null)

export function ProjectGroupHeaderMenu(props: ProjectGroupHeaderMenuProps): React.JSX.Element {
  const {
    groupId,
    hostId,
    label,
    projectGroup,
    onRefreshProjectGroup,
    onCollapseProjectGroup,
    onRename,
    onDelete
  } = props
  const t = useTranslate()
  const scope = useContext(ProjectGroupHeaderMenuContext)
  const [localOpen, setLocalOpen] = useState(false)
  const open = scope ? scope.buttonMenuOpen : localOpen
  const onOpenChange = scope ? scope.onButtonOpenChange : setLocalOpen
  const hasOpened = useLatchedOpen(open)
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className={REPO_HEADER_ACTION_BUTTON_CLASS}
          data-repo-header-action=""
          aria-label={t(
            'auto.components.sidebar.WorktreeList.79465e9034',
            'Group actions for {{value0}}',
            { value0: label }
          )}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={stopRepoHeaderKeyboardToggle}
          onPointerDown={handleRepoHeaderActionPointerDown}
        >
          <Ellipsis className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      {hasOpened ? (
        <React.Suspense fallback={null}>
          <LazyProjectGroupHeaderMenuContent
            groupId={groupId}
            hostId={hostId}
            label={label}
            projectGroup={projectGroup}
            onRefreshProjectGroup={onRefreshProjectGroup}
            onCollapseProjectGroup={onCollapseProjectGroup}
            onRename={onRename}
            onDelete={onDelete}
          />
        </React.Suspense>
      ) : null}
    </DropdownMenu>
  )
}

export function ProjectGroupHeaderMenuScope({
  children,
  ...props
}: ProjectGroupHeaderMenuProps & {
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [anchorPoint, setAnchorPoint] = useState<MenuAnchorPoint | null>(null)
  const hasOpenedContextMenu = useLatchedOpen(open && anchorPoint !== null)
  const requestOpen = useCallback((point: MenuAnchorPoint | null): void => {
    setAnchorPoint(point)
    setOpen(true)
  }, [])
  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      if (!nextOpen) {
        setOpen(false)
        setAnchorPoint(null)
        return
      }
      requestOpen(null)
    },
    [requestOpen]
  )
  const buttonMenuOpen = open && anchorPoint === null
  const contextValue = useMemo<ProjectGroupHeaderMenuContextValue>(
    () => ({ buttonMenuOpen, onButtonOpenChange: handleOpenChange }),
    [buttonMenuOpen, handleOpenChange]
  )
  const handleContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      event.preventDefault()
      event.stopPropagation()
      // Why: right-clicks on the open menu bubble here through its portal and would move it onto another group.
      if (!isEventTargetInsideCurrentTarget(event.currentTarget, event.target)) {
        return
      }
      const isKeyboardTrigger = event.clientX === 0 && event.clientY === 0
      if (isKeyboardTrigger) {
        requestOpen(null)
        return
      }
      requestOpen({
        x: event.clientX,
        y: event.clientY,
        orderHoldList: orderHoldListOf(event.currentTarget)
      })
    },
    [requestOpen]
  )
  return (
    <ProjectGroupHeaderMenuContext.Provider value={contextValue}>
      <div className="relative" onContextMenu={handleContextMenu}>
        {children}
        {anchorPoint !== null ? (
          <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
            <DropdownMenuPointAnchor {...anchorPoint} />
            {hasOpenedContextMenu ? (
              <React.Suspense fallback={null}>
                <LazyProjectGroupHeaderMenuContent {...props} align="start" sideOffset={0} />
              </React.Suspense>
            ) : null}
          </DropdownMenu>
        ) : null}
      </div>
    </ProjectGroupHeaderMenuContext.Provider>
  )
}

export function ProjectGroupCreateWorkspaceButton({
  projectGroup,
  label,
  pathStatus,
  disabled,
  onCreate
}: {
  projectGroup: ProjectGroup
  label: string
  pathStatus: FolderWorkspacePathStatus | null
  disabled: boolean
  onCreate: (projectGroup: ProjectGroup) => void
}): React.JSX.Element {
  const t = useTranslate()
  const createLabel = t(
    'auto.components.sidebar.WorktreeList.bd37a57ac8',
    'Create workspace for {{value0}}',
    { value0: label }
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-repo-header-action=""
          className={cn(
            REPO_HEADER_ACTION_BUTTON_CLASS,
            disabled &&
              'cursor-not-allowed text-muted-foreground/60 hover:bg-transparent hover:text-muted-foreground/60'
          )}
          aria-label={createLabel}
          {...keepPaneFocusPressProps}
          aria-disabled={disabled}
          onKeyDown={stopRepoHeaderKeyboardToggle}
          onPointerDown={handleRepoHeaderActionPointerDown}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (disabled) {
              return
            }
            onCreate(projectGroup)
          }}
        >
          <Plus className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {pathStatus?.exists === false
          ? getFolderWorkspacePathStatusDescription(pathStatus, t)
          : createLabel}
      </TooltipContent>
    </Tooltip>
  )
}
