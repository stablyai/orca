import React, { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Ellipsis, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { errorMessage } from '#shared/errors/error-message'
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
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { GroupHeaderRow, WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import { useTranslate } from '@/i18n/use-translate'
import { returnFocusFromBody } from '@/components/languages/focus-return'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle,
  stopRepoHeaderMenuEvent
} from './header-event-guards'
import { orphanProjectActionHostId } from './orphan-project-action-host'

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
    toast.error(errorMessage(error))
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
  const actionButtonRef = useRef<HTMLButtonElement>(null)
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
                ref={actionButtonRef}
                type="button"
                variant="ghost-muted"
                size="icon-xs"
                className="shrink-0"
                data-repo-header-action=""
                data-orphan-repo-header-action=""
                aria-label={t(
                  'sidebar.unified.orphanProject.actionsFor',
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
            {t('sidebar.unified.orphanProject.actions', 'Project actions')}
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
            {t('sidebar.unified.orphanProject.remove', 'Remove orphaned project…')}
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
          onCloseAutoFocus={() => returnFocusFromBody(actionButtonRef.current)}
          onClick={stopRepoHeaderMenuEvent}
          onKeyDown={stopRepoHeaderMenuEvent}
        >
          <DialogHeader>
            <DialogTitle>
              {t('sidebar.unified.orphanProject.removeTitle', 'Remove orphaned project {{name}}?', {
                name: label
              })}
            </DialogTitle>
            <DialogDescription>
              {t(
                'sidebar.unified.orphanProject.removeDescription',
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
                ? t('sidebar.unified.orphanProject.removing', 'Removing…')
                : t('sidebar.unified.orphanProject.removeConfirm', 'Remove orphaned project')}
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
  const orphanHostId = orphanProjectActionHostId(row.hostWorktreeIds)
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
