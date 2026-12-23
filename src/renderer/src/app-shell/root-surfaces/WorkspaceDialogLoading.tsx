import { useRef } from 'react'
import { returnFocusFromBody } from '@/components/languages/focus-return'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'

// Own focus during a cold import so typing cannot reach the underlying terminal.
export function WorkspaceDialogLoading({
  modal,
  opener
}: {
  modal: 'worktree-palette' | 'new-workspace-composer'
  opener?: HTMLElement | null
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
        onCloseAutoFocus={(event) => {
          if (useAppStore.getState().activeModal === modal) {
            event.preventDefault()
          } else if (dismissedRef.current) {
            returnFocusFromBody(opener)
          }
        }}
      >
        <div className="flex items-center gap-2">
          <LoadingSpinner className="size-4" />
          <DialogTitle>
            {modal === 'worktree-palette'
              ? t('auto.components.WorktreeJumpPalette.4ee378034d', 'Jump to...')
              : t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')}
          </DialogTitle>
        </div>
      </DialogContent>
    </Dialog>
  )
}
