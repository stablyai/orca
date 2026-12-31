import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { selectOpenCreateFormData } from '@/store/slices/ui/start-page-state'
import {
  subscribeAppStoreKeys,
  useAppStoreFields,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import { requestContextualTourWhenReady } from './request-contextual-tour-when-ready'
import { useContextualTour } from './use-contextual-tour'

export function openWorkspaceCreationComposerWithTourHandoff(options?: {
  startsWorkspace?: boolean
  reopenAnyDraft?: boolean
  restoreBrowserFocus?: boolean
}): void {
  appStoreActions.openModal('new-workspace-composer', { telemetrySource: 'sidebar', ...options })
}

let pendingGuide: { id: string; cancel: () => void } | undefined

// A lazy composer may mount much later. Leaving its page must invalidate the request even before mount.
export function prepareSetupGuideWorkspaceTour(id: string): void {
  pendingGuide?.cancel()
  const cancel = (): void => {
    unsubscribe()
    pendingGuide = undefined
  }
  const unsubscribe = subscribeAppStoreKeys(
    ['activeModal', 'modalData', 'activeView', 'startPages', 'activeContextualTourId'],
    () => {
      const state = useAppStore.getState()
      if (
        selectOpenCreateFormData(state)?.setupGuideTourRequestId !== id ||
        state.activeContextualTourId === 'workspace-creation'
      ) {
        cancel()
      }
    }
  )
  pendingGuide = { id, cancel }
}

export function useWorkspaceCreationTour({
  enabled,
  projectLocked,
  explicitSource
}: {
  enabled: boolean
  projectLocked: boolean
  explicitSource: string | undefined
}): void {
  const inDialog = useAppStoreKey('activeModal', (modal) => modal === 'new-workspace-composer')
  useContextualTour(
    'workspace-creation',
    enabled,
    explicitSource ?? (inDialog ? 'workspace_creation_modal' : 'workspace_creation_visible'),
    // The first step asks users to pick a project, which a project window fixes in place.
    { held: projectLocked }
  )

  const guideId = useAppStoreFields(
    ['activeModal', 'modalData', 'activeView', 'startPages'],
    (state) => selectOpenCreateFormData(state)?.setupGuideTourRequestId
  )
  useEffect(() => {
    if (
      !enabled ||
      projectLocked ||
      explicitSource !== 'setup_guide_parallel_work' ||
      !guideId ||
      pendingGuide?.id !== guideId
    ) {
      return
    }
    return requestContextualTourWhenReady({
      id: 'workspace-creation',
      source: explicitSource,
      wasFeaturePreviouslyInteracted: false,
      waitForActiveTourToClear: true,
      shouldContinue: () => pendingGuide?.id === guideId
    })
  }, [enabled, explicitSource, guideId, projectLocked])

  // The dialog owns the handoff so closing it also cancels a pending request.
  useEffect(() => {
    if (!enabled || projectLocked || !inDialog || explicitSource !== 'workspace_creation_modal') {
      return
    }
    return requestContextualTourWhenReady({
      id: 'workspace-creation',
      source: explicitSource,
      wasFeaturePreviouslyInteracted: false,
      waitForActiveTourToClear: true,
      shouldContinue: () => {
        const state = useAppStore.getState()
        return (
          state.activeModal === 'new-workspace-composer' &&
          state.modalData.contextualTourSource === explicitSource &&
          !state.contextualToursSeenIds.includes('workspace-creation')
        )
      }
    })
  }, [enabled, projectLocked, explicitSource, inDialog])
}
