import React from 'react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { formatBytes } from '../../../../../shared/text/format-bytes'

export function WorkspaceCleanupPickFooter({
  selectedCount,
  selectedSizeBytes = null,
  selectedSizeLabel = null,
  deleteBlocked,
  onClearSelection,
  onClose,
  onDelete
}: {
  selectedCount: number
  /** Combined measured bytes of selected workspaces when disk sizes are available. */
  selectedSizeBytes?: number | null
  /** Formatted size override (used by fixtures). */
  selectedSizeLabel?: string | null
  /** A delete is already running, so another cannot start. */
  deleteBlocked: boolean
  onClearSelection?: () => void
  onClose?: () => void
  onDelete: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const resolvedSizeLabel =
    selectedSizeLabel ?? (selectedSizeBytes !== null ? formatBytes(selectedSizeBytes) : null)
  const selectedSummary =
    selectedCount > 0 && resolvedSizeLabel
      ? t('components.workspace.cleanup.footer.selectedWithSize', '{{count}} selected · {{size}}', {
          count: selectedCount,
          size: resolvedSizeLabel
        })
      : t('components.workspace.cleanup.footer.selected', '{{count}} selected', {
          count: selectedCount
        })
  const deleteButton = (
    <Button
      variant="destructive"
      size="sm"
      disabled={selectedCount === 0 || deleteBlocked}
      data-workspace-cleanup-bulk-delete
      onClick={onDelete}
    >
      {t('components.workspace.cleanup.footer.delete', 'Delete {{count}} workspaces', {
        count: selectedCount,
        defaultValue_one: 'Delete {{count}} workspace'
      })}
    </Button>
  )
  return (
    <div className="bg-muted/30">
      <DialogFooter
        variant="bar"
        className="flex-row flex-wrap items-center justify-between sm:justify-between"
      >
        <div className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground">
          <span>{selectedSummary}</span>
          {selectedCount > 0 && !deleteBlocked && onClearSelection ? (
            <Button variant="ghost-muted" size="xs" onClick={onClearSelection}>
              {t('components.workspace.cleanup.footer.clearSelection', 'Clear')}
            </Button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {onClose ? (
            <Button variant="ghost-muted" size="sm" onClick={onClose}>
              {t('auto.components.workspace.cleanup.WorkspaceCleanupDialog.191f0bc98e', 'Close')}
            </Button>
          ) : null}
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
      </DialogFooter>
    </div>
  )
}
