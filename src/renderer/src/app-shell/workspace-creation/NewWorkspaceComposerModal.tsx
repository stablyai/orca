import type { ComposerModalData } from '@/components/new-workspace/composer/composer-modal-data'
import React, { Suspense, useCallback, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { DirectWorkItemSetupDialog } from '@/components/new-workspace/composer/composer-lazy-dialogs'
import { NewWorkspaceComposerDialog } from '@/components/new-workspace/composer/NewWorkspaceComposerDialog'
import { useMountedRef } from '@/hooks/useMountedRef'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { NewWorkspaceComposerBody } from '@/components/start-page/NewWorkspaceComposerBody'

export default function NewWorkspaceComposerModal({
  opener
}: {
  opener?: HTMLElement | null
}): React.JSX.Element | null {
  const visible = useAppStoreKey('activeModal', (s) => s === 'new-workspace-composer')
  const modalData: ComposerModalData | undefined = useAppStoreKey('modalData')

  if (!visible) {
    return null
  }
  if (modalData?.directSetup) {
    return (
      <Suspense fallback={null}>
        <DirectWorkItemSetupDialog key={modalData.directSetup.id} request={modalData.directSetup} />
      </Suspense>
    )
  }

  return (
    <ComposerModalBody
      modalData={modalData ?? {}}
      opener={opener}
      onClose={appStoreActions.closeModal}
    />
  )
}

function ComposerModalBody({
  modalData,
  opener,
  onClose
}: {
  modalData: ComposerModalData
  opener: HTMLElement | null | undefined
  onClose: () => void
}): React.JSX.Element {
  const submitCancelledRef = useRef(false)
  const [hasUnsavedDraft, setHasUnsavedDraft] = useState(false)
  const handleDismiss = useCallback(() => {
    submitCancelledRef.current = true
    onClose()
  }, [onClose])
  const isSubmissionCancelled = useCallback(() => submitCancelledRef.current, [])
  const mountedRef = useMountedRef()
  // A late create closes its own dialog, even one a crash or sign-in screen hides, but never a newer one.
  const handleSubmitted = useCallback(() => {
    if (mountedRef.current || useAppStore.getState().modalData === modalData) {
      onClose()
    }
  }, [mountedRef, modalData, onClose])

  return (
    <NewWorkspaceComposerDialog
      opener={opener}
      hasUnsavedDraft={hasUnsavedDraft}
      onDismiss={handleDismiss}
      wasDismissed={isSubmissionCancelled}
    >
      <NewWorkspaceComposerBody
        modalData={modalData}
        onClose={handleSubmitted}
        isSubmissionCancelled={isSubmissionCancelled}
        onUnsavedDraftChange={setHasUnsavedDraft}
      />
    </NewWorkspaceComposerDialog>
  )
}
