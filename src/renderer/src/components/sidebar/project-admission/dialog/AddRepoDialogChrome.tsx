import type { ReactNode } from 'react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { unfoldProjectsSectionForReveal } from '../../worktree-list/navigation/reveal-ancestors'
import type { CloneActivity } from './clone-activity'
import type { AddRepoDialogStep } from './add-repo-dialog-types'
import { AddRepoStepIndicator } from './AddRepoStepIndicator'

export function AddRepoDialogChrome({
  children,
  hideBack = false,
  isAdding,
  cloneActivity,
  isOpen,
  onBack,
  onCloseAutoFocus,
  onOpenChange,
  step
}: {
  children: ReactNode
  hideBack?: boolean
  isAdding: boolean
  cloneActivity: CloneActivity | null
  isOpen: boolean
  onBack: () => void
  onCloseAutoFocus?: (event: Event) => void
  onOpenChange: (open: boolean) => void
  step: AddRepoDialogStep
}) {
  const showProgress = !!cloneActivity && cloneActivity.stage !== 'checking'
  const handleOpenChange = (open: boolean): void => {
    onOpenChange(open)
    if (!open && showProgress) {
      appStoreActions.setSidebarOpen(true)
      appStoreActions.setSidebarBody('workspaces')
      unfoldProjectsSectionForReveal({
        collapsedGroups: useAppStore.getState().collapsedGroups,
        toggleGroup: appStoreActions.toggleCollapsedGroup
      })
    }
  }
  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        // Radix calls this once the dialog's trap is live, so focusing Browse here cannot bounce through a parent dialog.
        onOpenAutoFocus={(event) => {
          const initialAction =
            event.currentTarget instanceof Element
              ? event.currentTarget.querySelector<HTMLElement>(
                  '[data-add-repo-initial-focus]:not(:disabled)'
                )
              : null
          if (initialAction) {
            event.preventDefault()
            initialAction.focus()
          }
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        showCloseButton={!showProgress}
        scrollable={showProgress}
        busy={cloneActivity?.stage === 'opening'}
        onInteractOutside={preventOutsideDismissWhenDirty(
          () => cloneActivity?.stage === 'checking'
        )}
        className={`min-w-0 ${showProgress ? 'overflow-x-hidden' : 'overflow-hidden'} sm:max-w-lg [&>*]:min-w-0 ${
          step === 'nested' ? 'max-h-[calc(100vh-2rem)] grid-rows-[auto_auto_minmax(0,1fr)]' : ''
        }`}
      >
        <AddRepoStepIndicator
          step={step}
          isAdding={isAdding}
          hideBack={hideBack || !!cloneActivity}
          onBack={onBack}
        />
        {children}
      </DialogContent>
    </Dialog>
  )
}
