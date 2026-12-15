import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePortalContainer } from '@/components/ui/portal-container-context'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'

/** Focus-owning dialog shell shown while the lazy Create modal chunk loads so keystrokes never leak into a focused terminal without pulling radix-ui/dialog into boot. */
export function NewWorkspaceComposerLoadingFallback(): React.JSX.Element {
  const t = useTranslate()
  const closeModal = appStoreActions.closeModal
  const portalContainer = usePortalContainer()
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const [preOpenFocus] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' &&
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== document.body
      ? document.activeElement
      : null
  )

  useLayoutEffect(() => {
    // Focus the dialog surface rather than a Close button so early Enter/Space never dismisses it.
    dialogRef.current?.focus({ preventScroll: true })
    return () => {
      // Avoid bouncing focus back to the terminal when unmounting for the resolved modal.
      if (
        useAppStore.getState().activeModal !== 'new-workspace-composer' &&
        preOpenFocus?.isConnected
      ) {
        requestAnimationFrame(() => preOpenFocus.focus({ preventScroll: true }))
      }
    }
  }, [preOpenFocus])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)) {
        event.preventDefault()
        event.stopPropagation()
        closeModal()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [closeModal])

  return createPortal(
    <>
      <div
        data-slot="dialog-overlay"
        data-state="open"
        className="fixed inset-0 z-50 animate-in fade-in-0 bg-black/55"
        onMouseDown={(event) => {
          event.preventDefault()
          closeModal()
        }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        data-slot="dialog-content"
        data-state="open"
        className="fixed top-[50%] left-[50%] z-50 flex max-h-[min(85vh,720px)] w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] flex-col gap-5 overflow-hidden rounded-xl border border-floating-border bg-dialog-surface p-5 text-foreground shadow-floating outline-none animate-in fade-in-0 zoom-in-95 duration-200 sm:max-w-lg"
      >
        <div className="flex flex-col gap-1.5 text-center sm:text-left">
          <h2 id={titleId} className="text-lg leading-none font-semibold">
            {t('auto.components.NewWorkspaceComposerModal.createWorkspace', 'Create workspace')}
          </h2>
          <p id={descriptionId} className="sr-only">
            {t(
              'components.newWorkspace.createDescription',
              'Choose the project and workspace name. Select an agent if you want to start one.'
            )}
          </p>
        </div>
        <div
          aria-busy="true"
          className="flex min-h-[120px] items-center justify-center py-6 text-muted-foreground"
        >
          <LoadingSpinner className="size-4" />
        </div>
      </div>
    </>,
    portalContainer ?? document.body
  )
}
