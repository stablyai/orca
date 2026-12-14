import { useTranslation } from 'react-i18next'
import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useRepoSshGate } from '@/lib/workspace/catalog/use-repo-ssh-gate'
import { Ellipsis, Plus } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type {
  Repo,
  WorktreeVisibilityDefaults
} from '../../../../../../shared/repository/repo-types'
import { REPO_HEADER_ACTION_BUTTON_CLASS } from './repo-header-action-button-class'
import { getRepoHeaderCreateState } from './repo-header-create-state'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'
import {
  fetchProjectHeaderWindowEntries,
  getImmediateProjectHeaderWindowEntries,
  type ResolvedProjectWindowEntry
} from './RepoHeaderWindowMenuItems'

const LazyRepoHeaderProjectActionsMenuContent = lazyWithRetry(
  () =>
    import('./RepoHeaderProjectActionsMenuContent').then((module) => ({
      default: module.RepoHeaderProjectActionsMenuContent
    })),
  { reloadKey: 'repo-header-project-actions-menu-content' }
)

export type RepoHeaderProjectActions = {
  getWorktreeVisibilityDefaults: (repo: Repo) => WorktreeVisibilityDefaults | undefined
  onOpenRepoSettings: (projectId: string, sectionId?: string) => void
  onOpenWorktreeVisibility: (repo: Repo) => void
  onCreateGroupFromRepo: (repo: Repo) => void
  onMoveProjectToGroup: (repo: Repo, groupId: string) => void
  onRemoveProjectFromGroup: (repo: Repo) => void
  onRemoveProject: (repo: Repo) => void
  /** `pinHost`: the header's rows all sit on its repo's host; `hostLocalized`: header is scoped under a host section. */
  onCreateForRepo: (repo: Repo, options: { pinHost: boolean; hostLocalized?: boolean }) => void
}

type RepoHeaderMenuContextValue = {
  readonly buttonMenuOpen: boolean
  readonly onButtonOpenChange: (open: boolean) => void
  readonly resolvedWindowEntries: readonly ResolvedProjectWindowEntry[] | null
}

const RepoHeaderMenuContext = createContext<RepoHeaderMenuContextValue | null>(null)

export function RepoHeaderMenuScope({
  repo,
  hostRepos,
  label,
  projectGroups,
  actions,
  children
}: {
  repo: Repo | null
  hostRepos?: ReadonlyMap<string, Repo>
  label: string
  projectGroups: readonly ProjectGroup[]
  actions: RepoHeaderProjectActions
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [anchorPoint, setAnchorPoint] = useState<{ x: number; y: number } | null>(null)
  const [resolvedWindowEntries, setResolvedWindowEntries] = useState<
    readonly ResolvedProjectWindowEntry[] | null
  >(null)
  const openRequestIdRef = useRef(0)
  const hasOpenedContextMenu = useLatchedOpen(open && anchorPoint !== null)

  const requestOpen = useCallback(
    (point: { x: number; y: number } | null): void => {
      if (!repo) {
        return
      }
      const requestId = openRequestIdRef.current + 1
      openRequestIdRef.current = requestId
      const immediate = getImmediateProjectHeaderWindowEntries(repo, hostRepos)
      setResolvedWindowEntries(immediate)
      setAnchorPoint(point)
      setOpen(true)
      if (immediate !== null) {
        return
      }
      void fetchProjectHeaderWindowEntries(repo, hostRepos)
        .then((entries) => {
          if (openRequestIdRef.current !== requestId) {
            return
          }
          setResolvedWindowEntries(entries)
        })
        .catch((error: unknown) => {
          if (openRequestIdRef.current !== requestId) {
            return
          }
          toast.error(
            error instanceof Error
              ? error.message
              : t('sidebar.windowMenu.destinationsFailed', 'Could not load window actions.')
          )
        })
    },
    [hostRepos, repo, t]
  )

  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      if (!nextOpen) {
        openRequestIdRef.current += 1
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
      resolvedWindowEntries
    }),
    [buttonMenuOpen, handleOpenChange, resolvedWindowEntries]
  )

  if (!repo) {
    return <>{children}</>
  }

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    const isKeyboardTrigger = event.clientX === 0 && event.clientY === 0
    if (isKeyboardTrigger) {
      requestOpen(null)
      return
    }
    const bounds = event.currentTarget.getBoundingClientRect()
    requestOpen({ x: event.clientX - bounds.left, y: event.clientY - bounds.top })
  }

  return (
    <RepoHeaderMenuContext.Provider value={contextValue}>
      <div className="relative" onContextMenu={handleContextMenu}>
        {children}
        {anchorPoint !== null ? (
          <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
            <DropdownMenuTrigger asChild>
              <button
                aria-hidden
                tabIndex={-1}
                className="pointer-events-none absolute size-px opacity-0"
                style={{ left: anchorPoint.x, top: anchorPoint.y }}
              />
            </DropdownMenuTrigger>
            {hasOpenedContextMenu ? (
              <React.Suspense fallback={null}>
                <LazyRepoHeaderProjectActionsMenuContent
                  repo={repo}
                  hostRepos={hostRepos}
                  label={label}
                  projectGroups={projectGroups}
                  actions={actions}
                  resolvedWindowEntries={resolvedWindowEntries}
                  align="start"
                  sideOffset={0}
                />
              </React.Suspense>
            ) : null}
          </DropdownMenu>
        ) : null}
      </div>
    </RepoHeaderMenuContext.Provider>
  )
}

// Memoized: the sidebar re-renders every header row when the active workspace changes.
export const RepoHeaderProjectActionsMenu = React.memo(function RepoHeaderProjectActionsMenu({
  repo,
  hostRepos,
  label,
  projectGroups,
  actions
}: {
  repo: Repo
  /** A header spanning hosts: every copy it shows, which Hide hides together. */
  hostRepos?: ReadonlyMap<string, Repo>
  label: string
  projectGroups: readonly ProjectGroup[]
  actions: RepoHeaderProjectActions
}): React.JSX.Element {
  const t = useTranslate()
  // Memoized: subscribe so a language change still repaints its labels.
  useTranslation()
  const scope = useContext(RepoHeaderMenuContext)
  const [localOpen, setLocalOpen] = useState(false)
  const [localResolved, setLocalResolved] = useState<readonly ResolvedProjectWindowEntry[] | null>(
    null
  )
  const localRequestIdRef = useRef(0)

  const handleLocalOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      localRequestIdRef.current += 1
      setLocalOpen(false)
      setLocalResolved(null)
      return
    }
    const requestId = localRequestIdRef.current + 1
    localRequestIdRef.current = requestId
    const immediate = getImmediateProjectHeaderWindowEntries(repo, hostRepos)
    setLocalResolved(immediate)
    setLocalOpen(true)
    if (immediate !== null) {
      return
    }
    void fetchProjectHeaderWindowEntries(repo, hostRepos)
      .then((entries) => {
        if (localRequestIdRef.current !== requestId) {
          return
        }
        setLocalResolved(entries)
      })
      .catch(() => {})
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
        <React.Suspense fallback={null}>
          <LazyRepoHeaderProjectActionsMenuContent
            repo={repo}
            hostRepos={hostRepos}
            label={label}
            projectGroups={projectGroups}
            actions={actions}
            resolvedWindowEntries={resolvedWindowEntries}
          />
        </React.Suspense>
      ) : null}
    </DropdownMenu>
  )
})

export function RepoHeaderRepoButtons({
  repo,
  hostRepos,
  label,
  pinHost,
  hostLocalized,
  projectGroups,
  actions
}: {
  repo: Repo
  hostRepos?: ReadonlyMap<string, Repo>
  label: string
  pinHost: boolean
  hostLocalized: boolean
  projectGroups: readonly ProjectGroup[]
  actions: RepoHeaderProjectActions
}): React.JSX.Element {
  return (
    <>
      <RepoHeaderProjectActionsMenu
        repo={repo}
        hostRepos={hostRepos}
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
  onCreateForRepo
}: {
  repo: Repo
  label: string
  pinHost?: boolean
  hostLocalized?: boolean
  onCreateForRepo: RepoHeaderProjectActions['onCreateForRepo']
}): React.JSX.Element {
  const t = useTranslate()
  // Memoized: subscribe so a language change still repaints its labels.
  useTranslation()
  const sshGate = useRepoSshGate(repo)
  const createState = getRepoHeaderCreateState({ repo, label, sshGate }, t)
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
            onKeyDown={stopRepoHeaderKeyboardToggle}
            onPointerDown={handleRepoHeaderActionPointerDown}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              onCreateForRepo(repo, { pinHost, hostLocalized })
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
