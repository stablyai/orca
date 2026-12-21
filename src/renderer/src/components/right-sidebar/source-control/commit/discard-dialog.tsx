import {
  type GitWorktreeChange,
  worktreeChange
} from '../../../../../../shared/git/paths/git-worktree-change'
import { useMemo, useRef } from 'react'
import { Trash, Undo2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiscardAllArea } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import {
  getDiscardAreaConfirmationCopy,
  getDiscardEntryConfirmationCopy
} from './discard-confirmation'
import { useTranslate } from '@/i18n/use-translate'

export type PendingDiscardConfirmation =
  | { kind: 'entry'; entry: GitStatusEntry }
  | { kind: 'area'; area: DiscardAllArea; paths: readonly GitWorktreeChange[] }

export function focusDiscardDialogConfirmButton(
  event: Event,
  confirmButton: HTMLButtonElement | null
): void {
  if (!confirmButton) {
    return
  }
  // Override Radix's initial Cancel focus so Enter confirms this destructive action.
  event.preventDefault()
  confirmButton.focus()
}

export function SourceControlDiscardDialog({
  pendingDiscard,
  onCancel,
  onConfirm
}: {
  pendingDiscard: PendingDiscardConfirmation | null
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirmButtonRef = useRef<HTMLButtonElement>(null)
  const target =
    pendingDiscard?.kind === 'entry'
      ? worktreeChange(pendingDiscard.entry)
      : pendingDiscard?.paths.length === 1
        ? pendingDiscard.paths[0]
        : undefined
  const rename = typeof target === 'object' ? target : undefined
  const showPaths = !!rename
  const pendingDiscardCopy = useMemo(() => {
    if (!pendingDiscard || showPaths) {
      return null
    }
    if (pendingDiscard.kind === 'entry') {
      return getDiscardEntryConfirmationCopy(pendingDiscard.entry)
    }
    return getDiscardAreaConfirmationCopy(pendingDiscard.area, pendingDiscard.paths.length)
  }, [pendingDiscard, showPaths])
  const PendingDiscardIcon = pendingDiscardCopy?.deleteAction ? Trash : Undo2

  return (
    <Dialog
      open={pendingDiscard !== null}
      onOpenChange={(open) => {
        if (!open) {
          onCancel()
        }
      }}
    >
      <DialogContent
        className="max-w-md"
        scrollable={showPaths}
        onOpenAutoFocus={(event) =>
          focusDiscardDialogConfirmButton(event, confirmButtonRef.current)
        }
      >
        <DialogHeader>
          <DialogTitle className="text-sm">
            {pendingDiscardCopy?.title ??
              t(
                'auto.components.right.sidebar.source.control.discard.dialog.1551c14668',
                'Discard changes?'
              )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {pendingDiscardCopy?.description ??
              t(
                'auto.components.right.sidebar.source.control.discard.dialog.0d2d88cba5',
                'This cannot be undone.'
              )}
          </DialogDescription>
        </DialogHeader>
        {rename ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs">
            <dt className="text-muted-foreground">
              {t('sourceControl.discard.restore', 'Restore')}
            </dt>
            <dd className="break-all font-medium text-foreground">{rename.oldPath}</dd>
            <dt className="text-muted-foreground">{t('sourceControl.discard.delete', 'Delete')}</dt>
            <dd className="break-all font-medium text-foreground">{rename.path}</dd>
          </dl>
        ) : pendingDiscard?.kind === 'area' ? (
          <div className="rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
            {t(
              'auto.components.right.sidebar.source.control.discard.dialog.fileCount',
              '{{count}} files',
              { count: pendingDiscard.paths.length, defaultValue_one: '{{count}} file' }
            )}
          </div>
        ) : pendingDiscard?.kind === 'entry' ? (
          <div className="rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs">
            <div className="break-all font-medium text-foreground">{pendingDiscard.entry.path}</div>
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            {t('auto.components.right.sidebar.source.control.discard.dialog.3bc61dc989', 'Cancel')}
          </Button>
          <Button
            ref={confirmButtonRef}
            type="button"
            variant="destructive"
            autoFocus
            onClick={onConfirm}
          >
            <PendingDiscardIcon className="size-4" />
            {pendingDiscardCopy?.confirmLabel ??
              t(
                'auto.components.right.sidebar.source.control.discard.dialog.15efa778e3',
                'Discard'
              )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
