import React, { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { useRepoSshGate } from '@/lib/workspace/catalog/use-repo-ssh-gate'
import { Ellipsis, Plus } from 'lucide-react'
import { lazyWithLocalRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import {
  DropdownMenuPointAnchor,
  type MenuAnchorPoint
} from '@/components/ui/dropdown-menu-point-anchor'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type {
  Repo,
  WorktreeVisibilityDefaults
} from '../../../../../../shared/repository/repo-types'
import { isEventTargetInsideCurrentTarget } from '../../workspace-card/controller/worktree-card-dom-events'
import { orderHoldListOf } from '../listing/use-order-hold'
import { REPO_HEADER_ACTION_BUTTON_CLASS } from './repo-header-action-button-class'
import { getRepoHeaderCreateState } from './repo-header-create-state'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'
import {
  getProjectHeaderWindowEntries,
  type ResolvedProjectWindowEntry
} from './RepoHeaderWindowMenuItems'

const LazyRepoHeaderProjectActionsMenuContent = lazyWithLocalRetry(
  () =>
    import('./RepoHeaderProjectActionsMenuContent').then((module) => ({
      default: module.RepoHeaderProjectActionsMenuContent
    })),
  { reloadKey: 'repo-header-project-actions-menu-content' }
)

const LazyBotTeamShareDialogHost = lazyWithLocalRetry(
  () =>
    import('@/components/bots/team-share/BotTeamShareDialogHost').then((module) => ({
      default: module.BotTeamShareDialogHost
    })),
  { reloadKey: 'repo-header-bot-team-share-dialog' }
)

export type RepoHeaderProjectActions = {
  getWorktreeVisibilityDefaults: (repo: Repo) => WorktreeVisibilityDefaults | undefined
  onOpenRepoSettings: (repo: Repo, sectionId?: string) => void
  onOpenWorktreeVisibility: (repo: Repo) => void
  onCreateGroupFromRepo: (repo: Repo) => void
  onMoveProjectToGroup: (repo: Repo, groupId: string) => void
  onRemoveProjectFromGroup: (repo: Repo) => void
  onRemoveProject: (repo: Repo) => void
  /** `pinHost`: the header's rows all sit on its repo's host; `hostLocalized`: header is scoped under a host section. */
  onCreateForRepo: (
    repo: Repo,
    options: { pinHost: boolean; hostLocalized?: boolean; startsChat?: boolean }
  ) => void
}

type RepoHeaderMenuContextValue = {
  readonly buttonMenuOpen: boolean
  readonly onButtonOpenChange: (open: boolean) => void
  readonly resolvedWindowEntries: readonly ResolvedProjectWindowEntry[] | null
  readonly onShareBot: (bot: Bot) => void
}

const RepoHeaderMenuContext = createContext<RepoHeaderMenuContextValue | null>(null)

export function RepoHeaderMenuScope({
  repo,
  iconRepo,
  hostRepos,
  headerHostId,
  label,
  projectGroups,
  actions,
  children
}: {
  repo: Repo | null
  iconRepo?: Repo
  hostRepos?: ReadonlyMap<string, Repo>
  headerHostId?: ExecutionHostId
  label: string
  projectGroups: readonly ProjectGroup[]
  actions: RepoHeaderProjectActions
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [anchorPoint, setAnchorPoint] = useState<MenuAnchorPoint | null>(null)
  const [resolvedWindowEntries, setResolvedWindowEntries] = useState<
    readonly ResolvedProjectWindowEntry[] | null
  >(null)
  const [sharingBot, setSharingBot] = useState<Bot | null>(null)
  const hasOpenedContextMenu = useLatchedOpen(open && anchorPoint !== null)

  const requestOpen = useCallback(
    (point: MenuAnchorPoint | null): void => {
      if (!repo) {
        return
      }
      setResolvedWindowEntries(getProjectHeaderWindowEntries(repo, hostRepos))
      setAnchorPoint(point)
      setOpen(true)
    },
    [hostRepos, repo]
  )

  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      if (!nextOpen) {
        setOpen(false)
        setAnchorPoint(null)
        setResolvedWindowEntries(null)
        return
      }
      requestOpen(null)
    },
    [requestOpen]
  )

  const buttonMenuOpen = open && anchorPoint === null
  const contextValue = useMemo<RepoHeaderMenuContextValue>(
    () => ({
      buttonMenuOpen,
      onButtonOpenChange: handleOpenChange,
      resolvedWindowEntries,
      onShareBot: setSharingBot
    }),
    [buttonMenuOpen, handleOpenChange, resolvedWindowEntries]
  )

  if (!repo) {
    return <>{children}</>
  }

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    // Why: right-clicks on the open menu bubble here through its portal and would move it onto another project.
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
  }

  return (
    <RepoHeaderMenuContext.Provider value={contextValue}>
      <div className="relative" onContextMenu={handleContextMenu}>
        {children}
        {anchorPoint !== null ? (
          <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
            <DropdownMenuPointAnchor {...anchorPoint} />
            {hasOpenedContextMenu ? (
              <LazyRepoHeaderProjectActionsMenuContent
                fallback={null}
                repo={repo}
                iconRepo={iconRepo}
                hostRepos={hostRepos}
                headerHostId={headerHostId}
                label={label}
                projectGroups={projectGroups}
                actions={actions}
                resolvedWindowEntries={resolvedWindowEntries}
                onShareBot={setSharingBot}
                align="start"
                sideOffset={0}
              />
            ) : null}
          </DropdownMenu>
        ) : null}
        {sharingBot ? (
          <LazyBotTeamShareDialogHost
            fallback={null}
            bot={sharingBot}
            onClose={() => setSharingBot(null)}
          />
        ) : null}
      </div>
    </RepoHeaderMenuContext.Provider>
  )
}

// Memoized: the sidebar re-renders every header row when the active workspace changes.
export const RepoHeaderProjectActionsMenu = React.memo(function RepoHeaderProjectActionsMenu({
  repo,
  iconRepo,
  hostRepos,
  headerHostId,
  label,
  projectGroups,
  actions
}: {
  repo: Repo
  /** The checkout the header's icon comes from; only Change Project Icon opens on it. */
  iconRepo?: Repo
  /** A header spanning hosts: every copy it shows, which Hide hides together. */
  hostRepos?: ReadonlyMap<string, Repo>
  headerHostId?: ExecutionHostId
  label: string
  projectGroups: readonly ProjectGroup[]
  actions: RepoHeaderProjectActions
}): React.JSX.Element {
  const t = useTranslate()
  const scope = useContext(RepoHeaderMenuContext)
  const [localOpen, setLocalOpen] = useState(false)
  const [localResolved, setLocalResolved] = useState<readonly ResolvedProjectWindowEntry[] | null>(
    null
  )

  const handleLocalOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      setLocalOpen(false)
      setLocalResolved(null)
      return
    }
    setLocalResolved(getProjectHeaderWindowEntries(repo, hostRepos))
    setLocalOpen(true)
  }

  const open = scope ? scope.buttonMenuOpen : localOpen
  const onOpenChange = scope ? scope.onButtonOpenChange : handleLocalOpenChange
  const resolvedWindowEntries = scope ? scope.resolvedWindowEntries : localResolved
  const hasOpened = useLatchedOpen(open)

  return (
    <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={REPO_HEADER_ACTION_BUTTON_CLASS}
              data-repo-header-action=""
              data-repo-header-actions-menu-trigger=""
              aria-label={t(
                'auto.components.sidebar.WorktreeList.609633a9e6',
                'Project actions for {{value0}}',
                { value0: label }
              )}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={stopRepoHeaderKeyboardToggle}
              onPointerDown={handleRepoHeaderActionPointerDown}
            >
              <Ellipsis className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {t('auto.components.sidebar.WorktreeList.2ef41bf9a7', 'Project actions')}
        </TooltipContent>
      </Tooltip>
      {hasOpened ? (
        <LazyRepoHeaderProjectActionsMenuContent
          fallback={null}
          repo={repo}
          iconRepo={iconRepo}
          hostRepos={hostRepos}
          headerHostId={headerHostId}
          label={label}
          projectGroups={projectGroups}
          actions={actions}
          resolvedWindowEntries={resolvedWindowEntries}
          onShareBot={scope?.onShareBot}
        />
      ) : null}
    </DropdownMenu>
  )
})

export function RepoHeaderRepoButtons({
  repo,
  iconRepo,
  hostRepos,
  headerHostId,
  label,
  pinHost,
  hostLocalized,
  startsChat,
  projectGroups,
  actions
}: {
  repo: Repo
  iconRepo?: Repo
  hostRepos?: ReadonlyMap<string, Repo>
  headerHostId?: ExecutionHostId
  label: string
  pinHost: boolean
  hostLocalized: boolean
  /** The thread list's heading: its plus starts a chat, as the list's own plus does. */
  startsChat?: boolean
  projectGroups: readonly ProjectGroup[]
  actions: RepoHeaderProjectActions
}): React.JSX.Element {
  return (
    <>
      <RepoHeaderProjectActionsMenu
        repo={repo}
        iconRepo={iconRepo}
        hostRepos={hostRepos}
        headerHostId={headerHostId}
        label={label}
        projectGroups={projectGroups}
        actions={actions}
      />
      <RepoHeaderCreateWorkspaceButton
        key={`${repo.executionHostId ?? 'local'}:${repo.connectionId ?? ''}`}
        repo={repo}
        label={label}
        pinHost={pinHost}
        hostLocalized={hostLocalized}
        startsChat={startsChat}
        onCreateForRepo={actions.onCreateForRepo}
      />
    </>
  )
}

export const RepoHeaderCreateWorkspaceButton = React.memo(function RepoHeaderCreateWorkspaceButton({
  repo,
  label,
  pinHost = false,
  hostLocalized = false,
  startsChat = false,
  onCreateForRepo
}: {
  repo: Repo
  label: string
  pinHost?: boolean
  hostLocalized?: boolean
  startsChat?: boolean
  onCreateForRepo: RepoHeaderProjectActions['onCreateForRepo']
}): React.JSX.Element {
  const t = useTranslate()
  const sshGate = useRepoSshGate(repo)
  const createState = getRepoHeaderCreateState({ repo, label, sshGate, startsChat }, t)
  const fallbackLabel = t(
    'auto.components.sidebar.WorktreeList.bb85cd86ba',
    'Create workspace for {{value0}}',
    { value0: label }
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {createState?.disabled ? (
          <span
            className="inline-flex size-5 shrink-0 cursor-not-allowed"
            data-repo-header-action=""
            tabIndex={0}
            aria-label={createState.ariaLabel}
            onKeyDown={stopRepoHeaderKeyboardToggle}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={handleRepoHeaderActionPointerDown}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="pointer-events-none size-5 shrink-0 rounded-md text-muted-foreground transition-opacity opacity-60"
              aria-label={createState.ariaLabel}
              disabled
            >
              <Plus className="size-3" />
            </Button>
          </span>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className={REPO_HEADER_ACTION_BUTTON_CLASS}
            data-repo-header-action=""
            aria-label={createState?.ariaLabel ?? fallbackLabel}
            {...keepPaneFocusPressProps}
            onKeyDown={stopRepoHeaderKeyboardToggle}
            onPointerDown={handleRepoHeaderActionPointerDown}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              onCreateForRepo(repo, { pinHost, hostLocalized, startsChat })
            }}
          >
            <Plus className="size-3" />
          </Button>
        )}
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {createState?.tooltip ?? fallbackLabel}
      </TooltipContent>
    </Tooltip>
  )
})
