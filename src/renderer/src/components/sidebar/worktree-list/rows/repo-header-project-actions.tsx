import { useTranslation } from 'react-i18next'
import React, { useState } from 'react'
import { useRepoSshGate } from '@/lib/workspace/catalog/use-repo-ssh-gate'
import { Ellipsis, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  GroupHeaderRow,
  WorktreeGroupBy
} from '../../../../../../shared/sidebar-list/row-types'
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
  stopRepoHeaderKeyboardToggle,
  stopRepoHeaderMenuEvent
} from './header-event-guards'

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
  const [open, setOpen] = useState(false)
  const hasOpened = useLatchedOpen(open)
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={REPO_HEADER_ACTION_BUTTON_CLASS}
              data-repo-header-action=""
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
          />
        </React.Suspense>
      ) : null}
    </DropdownMenu>
  )
})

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

async function runOrphanProjectRemoval(
  onRemoveOrphanProject: OrphanRepoHeaderActionsMenuProps['onRemoveOrphanProject'],
  repoId: string,
  hostId: ExecutionHostId,
  setBusy: (busy: boolean) => void,
  onRemoved: () => void
): Promise<void> {
  setBusy(true)
  try {
    await onRemoveOrphanProject(repoId, hostId)
    onRemoved()
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error))
  } finally {
    setBusy(false)
  }
}

type OrphanRepoHeaderActionsMenuProps = {
  repoId: string
  hostId: ExecutionHostId
  label: string
  onRemoveOrphanProject: (repoId: string, hostId: ExecutionHostId) => Promise<void>
}

export const OrphanRepoHeaderActionsMenu = React.memo(function OrphanRepoHeaderActionsMenu({
  repoId,
  hostId,
  label,
  onRemoveOrphanProject
}: OrphanRepoHeaderActionsMenuProps): React.JSX.Element {
  const t = useTranslate()
  useTranslation()
  const [open, setOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const handleRemove = (): Promise<void> =>
    runOrphanProjectRemoval(onRemoveOrphanProject, repoId, hostId, setBusy, () =>
      setConfirmOpen(false)
    )
  return (
    <>
      <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className={REPO_HEADER_ACTION_BUTTON_CLASS}
                data-repo-header-action=""
                data-orphan-repo-header-action=""
                aria-label={t(
                  'sidebar.orphanProject.actionsFor',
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
            {t('sidebar.orphanProject.actions', 'Project actions')}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          side="bottom"
          sideOffset={6}
          onPointerDown={stopRepoHeaderMenuEvent}
          onMouseDown={stopRepoHeaderMenuEvent}
          onPointerUp={stopRepoHeaderMenuEvent}
          onMouseUp={stopRepoHeaderMenuEvent}
          onClick={stopRepoHeaderMenuEvent}
          onKeyDown={stopRepoHeaderMenuEvent}
        >
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              setOpen(false)
              setConfirmOpen(true)
            }}
          >
            <Trash2 className="size-3.5" />
            {t('sidebar.orphanProject.remove', 'Remove orphaned project…')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={confirmOpen}
        onOpenChange={(next) => (!busy ? setConfirmOpen(next) : undefined)}
      >
        <DialogContent
          size="confirm"
          surface="security"
          busy={busy}
          initialFocus="cancel"
          onClick={stopRepoHeaderMenuEvent}
          onKeyDown={stopRepoHeaderMenuEvent}
        >
          <DialogHeader>
            <DialogTitle>
              {t('sidebar.orphanProject.removeTitle', 'Remove orphaned project {{name}}?', {
                name: label
              })}
            </DialogTitle>
            <DialogDescription>
              {t(
                'sidebar.orphanProject.removeDescription',
                "This removes Orca's records for its workspaces. Files on disk are NOT deleted."
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogCancel>
              {t('auto.components.sidebar.ForgetSshWorkspaceDialog.cancel', 'Cancel')}
            </DialogCancel>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => void handleRemove()}
              disabled={busy}
            >
              {busy
                ? t('sidebar.orphanProject.removing', 'Removing…')
                : t('sidebar.orphanProject.removeConfirm', 'Remove orphaned project')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
})

/** Orphan header action; a section spanning hosts has no single host to act on, so it renders nothing. */
export const OrphanRepoHeaderAction = React.memo(function OrphanRepoHeaderAction({
  ctx,
  row,
  label
}: {
  ctx: {
    groupBy: WorktreeGroupBy
    onRemoveOrphanProject?: (repoId: string, hostId: ExecutionHostId) => Promise<void>
  }
  row: GroupHeaderRow
  label: string
}): React.JSX.Element | null {
  const orphanHostId =
    row.hostId ?? (row.hostWorktreeIds?.size === 1 ? [...row.hostWorktreeIds.keys()][0] : undefined)
  if (
    ctx.groupBy !== 'repo' ||
    row.repo ||
    row.projectGroup ||
    !row.orphanRepoId ||
    !orphanHostId ||
    !ctx.onRemoveOrphanProject
  ) {
    return null
  }
  return (
    <OrphanRepoHeaderActionsMenu
      repoId={row.orphanRepoId}
      hostId={orphanHostId}
      label={label}
      onRemoveOrphanProject={ctx.onRemoveOrphanProject}
    />
  )
})
