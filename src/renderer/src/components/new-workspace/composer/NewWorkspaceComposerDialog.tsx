import { useRef, type ReactNode } from 'react'
import { returnFocusAfterCancel } from '@/components/dismiss/use-cancelled-dialog-focus'
import { dismissVisibleSparsePresetEditor } from '@/components/sparse/sparse-preset-draft'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { isModalShownAboveDefaultLayer } from '@/lib/overlay-interaction/visible-overlay'
import { getWorkspaceComposerInitialFocusTarget } from '@/lib/workspace/creation/workspace-composer-initial-focus'

export function NewWorkspaceComposerDialog({
  opener,
  hasUnsavedDraft,
  onDismiss,
  wasDismissed,
  children
}: {
  opener: HTMLElement | null | undefined
  hasUnsavedDraft: boolean
  onDismiss: () => void
  wasDismissed: () => boolean
  children: ReactNode
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)

  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent
        ref={dialogRef}
        data-unsaved-draft={hasUnsavedDraft || undefined}
        className="flex max-h-[min(85vh,720px)] flex-col overflow-hidden sm:max-w-lg"
        onInteractOutside={preventOutsideDismissWhenDirty(() => hasUnsavedDraft)}
        onEscapeKeyDown={(event) => {
          if (dismissVisibleSparsePresetEditor(dialogRef.current)) {
            event.preventDefault()
          }
        }}
        onOpenAutoFocus={(event) => {
          // Override Radix’s first-tabbable close button with the name/source field for immediate typing.
          event.preventDefault()
          const content = event.currentTarget as HTMLElement
          getWorkspaceComposerInitialFocusTarget(content)?.focus({ preventScroll: true })
          // Until the project is connected the name field is disabled; keep keys out of the terminal behind.
          if (!content.contains(document.activeElement) && !isModalShownAboveDefaultLayer()) {
            content.focus({ preventScroll: true })
          }
        }}
        onCloseAutoFocus={() => {
          if (wasDismissed()) {
            returnFocusAfterCancel(opener)
          }
        }}
      >
        {children}
      </DialogContent>
    </Dialog>
  )
}
