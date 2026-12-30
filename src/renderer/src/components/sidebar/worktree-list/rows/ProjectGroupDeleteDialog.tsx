import React, { useCallback, useId, useRef, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogDisclosure } from '@/components/ui/dialog-parts'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import { RemovalUnsavedFilesWarning } from '@/components/sidebar/workspace-actions/deletion/RemovalUnsavedFilesNotice'
import { useRemovalUnsavedFiles } from '@/components/sidebar/workspace-actions/deletion/use-removal-unsaved-files'

const NO_UNSAVED_TARGETS: readonly WorktreePurgeTarget[] = []

type ProjectGroupDeleteDialogProps = {
  open: boolean
  groupName: string
  /** Workspaces of the group itself, deleted with it. */
  workspaceCount: number
  projectCount: number
  projectNames: string[]
  /** Removing a contained project can destroy a recipe VM, or that is not known yet. */
  touchesRecipeVm: boolean
  removeContainedProjects: boolean
  onRemoveContainedProjectsChange: (removeContainedProjects: boolean) => void
  onOpenChange: (open: boolean) => void
  onConfirm: () => Promise<void> | void
  /** Workspaces the contained-project removal closes. */
  unsavedTargets?: readonly WorktreePurgeTarget[]
}

export function ProjectGroupDeleteDialog({
  open,
  groupName,
  workspaceCount,
  projectCount,
  projectNames,
  touchesRecipeVm,
  removeContainedProjects,
  onRemoveContainedProjectsChange,
  onOpenChange,
  onConfirm,
  unsavedTargets = NO_UNSAVED_TARGETS
}: ProjectGroupDeleteDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [deleting, setDeleting] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  // Keeps the name in place while the closed dialog fades out.
  const [shownName, setShownName] = useState(groupName)
  const mountedRef = useRef(true)
  const confirmButtonRef = useRef<HTMLButtonElement>(null)
  const workspacesId = useId()
  const removeProjectsId = useId()
  const unsavedWarningId = useId()
  const unsavedFiles = useRemovalUnsavedFiles(unsavedTargets, open)
  const removeContainedProjectCopy = t(
    'auto.components.sidebar.ProjectGroupDeleteDialog.removeContainedProjects',
    'Remove {{count}} contained projects',
    { count: projectCount, defaultValue_one: 'Remove {{count}} contained project' }
  )

  const handleDialogContentRef = useCallback((node: HTMLDivElement | null): void => {
    // Track content attachment so late deletions cannot update closed dialog state.
    mountedRef.current = node !== null
  }, [])

  if (open && groupName !== shownName) {
    setShownName(groupName)
  }

  // Reset on open before paint so the destructive button cannot inherit a disabled frame.
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open && deleting) {
      setDeleting(false)
    }
  }

  const handleConfirm = useCallback(async () => {
    if (deleting) {
      return
    }
    setDeleting(true)
    try {
      await onConfirm()
      if (mountedRef.current) {
        setDeleting(false)
        onOpenChange(false)
      }
    } catch (error) {
      console.error('Failed to delete project group:', error)
      if (mountedRef.current) {
        setDeleting(false)
      }
    }
  }, [deleting, onConfirm, onOpenChange])

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && deleting) {
          return
        }
        if (!nextOpen) {
          setDeleting(false)
        }
        onOpenChange(nextOpen)
      }}
    >
      <DialogContent
        surface="security"
        ref={handleDialogContentRef}
        size="confirm"
        scrollable
        busy={deleting}
        // What goes with the group, without the project and file lists.
        aria-describedby={
          [
            workspaceCount > 0 && workspacesId,
            removeContainedProjects && projectCount > 0 && `${removeProjectsId}-description`,
            removeContainedProjects && unsavedFiles.length > 0 && unsavedWarningId
          ]
            .filter(Boolean)
            .join(' ') || undefined
        }
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          confirmButtonRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            {t('common.deleteNamed', 'Delete “{{name}}”?', { name: shownName })}
          </DialogTitle>
        </DialogHeader>
        {workspaceCount > 0 && (
          <DialogDescription id={workspacesId}>
            {t(
              'auto.components.sidebar.DeleteWorktreeDialog.alsoDeletesChildren',
              'Also deletes {{count}} child workspaces.',
              {
                count: workspaceCount,
                defaultValue_one: 'Also deletes {{count}} child workspace.'
              }
            )}
          </DialogDescription>
        )}
        {projectCount > 0 && (
          <div className="space-y-2 text-[13px]">
            {projectNames.length > 0 && (
              <DialogDisclosure
                label={t(
                  'auto.components.sidebar.ProjectGroupDeleteDialog.0e0e6764af',
                  'Contained projects'
                )}
              >
                <ul
                  className="scrollbar-sleek max-h-40 min-w-0 space-y-0.5 overflow-y-auto text-xs text-foreground"
                  aria-label={t(
                    'auto.components.sidebar.ProjectGroupDeleteDialog.0e0e6764af',
                    'Contained projects'
                  )}
                >
                  {projectNames.map((projectName, index) => (
                    <li key={`${projectName}:${index}`} className="[overflow-wrap:anywhere]">
                      {projectName}
                    </li>
                  ))}
                </ul>
              </DialogDisclosure>
            )}
            <div className="flex w-full items-start gap-2">
              <Checkbox
                id={removeProjectsId}
                checked={removeContainedProjects}
                disabled={deleting}
                onCheckedChange={(checked) => onRemoveContainedProjectsChange(checked === true)}
                aria-describedby={`${removeProjectsId}-description`}
                className="mt-0.5"
              />
              <span className="min-w-0 flex-1">
                <Label htmlFor={removeProjectsId} variant="dialog" className="block cursor-pointer">
                  {removeContainedProjectCopy}
                </Label>
                <span
                  id={`${removeProjectsId}-description`}
                  className="block text-muted-foreground"
                >
                  {touchesRecipeVm
                    ? t(
                        'auto.components.settings.RepositoryRemoveProjectSection.filesNoteVmRecipe',
                        'VM recipes decide whether their environments and files are deleted.'
                      )
                    : t(
                        'auto.components.sidebar.ProjectGroupDeleteDialog.55f75628c0',
                        'Project folders on disk are not deleted.'
                      )}
                </span>
              </span>
            </div>
          </div>
        )}
        {/* Out of flow while empty, so it adds no gap yet still announces the files when they appear. */}
        <div role="status" className="empty:absolute">
          <RemovalUnsavedFilesWarning files={unsavedFiles} warningId={unsavedWarningId} />
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={deleting}
            onClick={() => onOpenChange(false)}
          >
            {t('auto.components.sidebar.ProjectGroupDeleteDialog.ca65b78f78', 'Cancel')}
          </Button>
          <Button
            ref={confirmButtonRef}
            type="button"
            variant="destructive"
            size="sm"
            disabled={deleting}
            onClick={handleConfirm}
          >
            {deleting
              ? t('auto.components.sidebar.ProjectGroupDeleteDialog.2c14ce677a', 'Deleting...')
              : t('common.delete', 'Delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
