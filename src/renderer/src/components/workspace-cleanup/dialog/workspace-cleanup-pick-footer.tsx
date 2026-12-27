// @protected-copy: the footer that starts a bulk workspace delete.
import React from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function WorkspaceCleanupPickFooter({
  selectedCount,
  unsavedCount,
  deleteBlocked,
  onClose,
  onDelete
}: {
  /** Every ticked row, including ones the current preset or search hides. */
  selectedCount: number
  /** Ticked rows whose local changes a delete would lose. */
  unsavedCount: number
  /** A delete is already running, so another cannot start. */
  deleteBlocked: boolean
  onClose: () => void
  onDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const selectedSummary = [
    selectedCount > 0
      ? t('components.workspace.cleanup.footer.selected', '{{count}} selected', {
          count: selectedCount
        })
      : null,
    unsavedCount > 0
      ? t('components.workspace.cleanup.footer.unsaved', '{{count}} with unsaved files', {
          count: unsavedCount
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  const deleteButton = (
    <Button
      variant="destructive"
      size="sm"
      disabled={selectedCount === 0 || deleteBlocked}
      data-workspace-cleanup-bulk-delete
      onClick={onDelete}
    >
      {selectedCount > 0
        ? t('components.workspace.cleanup.footer.deleteCount', 'Delete {{count}}', {
            count: selectedCount
          })
        : t('common.delete', 'Delete')}
    </Button>
  )
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 px-4 py-3">
      <span className="mr-auto text-xs tabular-nums text-muted-foreground">{selectedSummary}</span>
      <div className="flex items-center gap-2">
        <Button variant="ghost-muted" size="sm" onClick={onClose}>
          {t('auto.components.workspace.cleanup.WorkspaceCleanupDialog.191f0bc98e', 'Close')}
        </Button>
        {deleteBlocked ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0}>{deleteButton}</span>
            </TooltipTrigger>
            <TooltipContent side="top">
              {t(
                'components.workspace.cleanup.footer.waitForDelete',
                'Wait for the current delete to finish.'
              )}
            </TooltipContent>
          </Tooltip>
        ) : (
          deleteButton
        )}
      </div>
    </div>
  )
}
