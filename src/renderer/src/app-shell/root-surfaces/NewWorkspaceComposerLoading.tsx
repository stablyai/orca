import { useRef } from 'react'
import { returnFocusAfterCancel } from '@/components/dismiss/use-cancelled-dialog-focus'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'

// Own focus during a cold import so typing cannot reach the underlying terminal.
export function NewWorkspaceComposerLoading({
  opener
}: {
  opener: HTMLElement | null
}): React.JSX.Element {
  const t = useTranslate()
  const dismissedRef = useRef(false)
  const handleDismiss = (): void => {
    dismissedRef.current = true
    appStoreActions.closeModal()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && handleDismiss()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        aria-busy="true"
        className="flex flex-col sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          if (useAppStore.getState().activeModal === 'new-workspace-composer') {
            event.preventDefault()
          } else if (dismissedRef.current) {
            returnFocusAfterCancel(opener)
          }
        }}
      >
        <div className="flex items-center gap-2">
          <LoadingSpinner className="size-4" />
          <DialogTitle>
            {t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')}
          </DialogTitle>
        </div>
        <div
          aria-hidden="true"
          className="flex min-h-[260px] animate-pulse flex-col justify-between gap-4 pt-2 motion-reduce:animate-none"
        >
          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="h-3 w-24 rounded bg-muted" />
              <div className="h-9 w-full rounded-md bg-muted/70" />
            </div>
            <div className="space-y-1.5">
              <div className="h-3 w-20 rounded bg-muted" />
              <div className="h-9 w-full rounded-md bg-muted/70" />
            </div>
            <div className="flex gap-2 pt-1">
              <div className="h-8 w-28 rounded-md bg-muted/60" />
              <div className="h-8 w-24 rounded-md bg-muted/60" />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
            <div className="h-8 w-16 rounded-md bg-muted/60" />
            <div className="h-8 w-28 rounded-md bg-muted" />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
