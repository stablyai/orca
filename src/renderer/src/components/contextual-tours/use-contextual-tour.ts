import { useEffect, useRef } from 'react'
import type { ContextualTourId } from '../../../../shared/feature-education/contextual-tours/contextual-tours'
import {
  hasFeatureInteraction,
  type FeatureInteractionState
} from '../../../../shared/feature-education/interactions/feature-interactions'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isContextualTourSessionConsumed,
  isContextualTourStartBlockedByProgress
} from '@/store/slices/ui/contextual-tour-start-gates'
import { appStoreActions } from '@/store/actions'
import { useTourHeldByStartPage } from './start-page-tour-gate'

const TOUR_SOURCES = {
  'workspace-board': 'workspace_board_visible',
  'workspace-agent-sessions': 'workspace_agent_sessions_visible',
  browser: 'browser_visible',
  'browser-extensions': 'browser_extensions_visible',
  'client-hosted-browser': 'client_hosted_browser_visible',
  tasks: 'tasks_open',
  automations: 'automations_open',
  'floating-workspace': 'floating_workspace_visible',
  'workspace-creation': 'workspace_creation_visible',
  'projects-collapse-all': 'project_header_collapsed',
  'app-rail': 'app_rail_intro'
} satisfies Record<ContextualTourId, string>

export type UseContextualTourOptions = {
  recordFeatureInteraction?: boolean | undefined
  featureInteractionPersisted?: Promise<void> | undefined
  wasFeaturePreviouslyInteracted?: boolean | undefined
}

export function createContextualTourInteractionSnapshot(args: {
  id: ContextualTourId
  featureInteractions: FeatureInteractionState
  recordFeatureInteraction: (id: ContextualTourId) => Promise<void>
  recordFeatureInteractionForTour: boolean
  featureInteractionPersisted?: Promise<void> | undefined
  wasFeaturePreviouslyInteracted?: boolean | undefined
}): { persisted: Promise<void>; wasPreviouslyInteracted: boolean } {
  const wasPreviouslyInteracted =
    args.wasFeaturePreviouslyInteracted ?? hasFeatureInteraction(args.featureInteractions, args.id)
  return {
    wasPreviouslyInteracted,
    persisted: args.recordFeatureInteractionForTour
      ? args.recordFeatureInteraction(args.id)
      : (args.featureInteractionPersisted ?? Promise.resolve())
  }
}

export async function shouldRequestContextualTourAfterInteraction(args: {
  id: ContextualTourId
  persisted: Promise<void>
  isCancelled: () => boolean
  getContextualToursSeenIds: () => ContextualTourId[]
}): Promise<boolean> {
  await args.persisted
  return !args.isCancelled() && !args.getContextualToursSeenIds().includes(args.id)
}

export function useContextualTour(
  id: ContextualTourId,
  enabled: boolean,
  source: string = TOUR_SOURCES[id],
  options: UseContextualTourOptions = {}
): void {
  const {
    recordFeatureInteraction: shouldRecordFeatureInteraction = true,
    featureInteractionPersisted,
    wasFeaturePreviouslyInteracted
  } = options
  const requestContextualTour = appStoreActions.requestContextualTour
  const suppressContextualTour = appStoreActions.suppressContextualTour
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  const activeModal = useAppStoreKey('activeModal')
  const heldByStartPage = useTourHeldByStartPage(id)
  const activeContextualTourId = useAppStoreKey('activeContextualTourId')
  const activeContextualTourSource = useAppStoreKey('activeContextualTourSource')
  const activeContextualTourSourceDetached = useAppStoreKey('activeContextualTourSourceDetached')
  const contextualToursSeenIds = useAppStoreKey('contextualToursSeenIds')
  const contextualToursAutoEligible = useAppStoreKey('contextualToursAutoEligible')
  const contextualToursStartedThisSession = useAppStoreKey('contextualToursStartedThisSession')
  const contextualToursOnboardingVisible = useAppStoreKey('contextualToursOnboardingVisible')
  const contextualToursBlockingSurfaceVisible = useAppStoreKey(
    'contextualToursBlockingSurfaceVisible'
  )
  const featureInteractions = useAppStoreKey('featureInteractions')
  const enabledInteractionSnapshotRef = useRef<{
    id: ContextualTourId
    source: string
    wasPreviouslyInteracted: boolean
    persisted: Promise<void>
  } | null>(null)

  useEffect(() => {
    if (!enabled || !persistedUIReady) {
      enabledInteractionSnapshotRef.current = null
      return
    }
    if (
      enabledInteractionSnapshotRef.current?.id === id &&
      enabledInteractionSnapshotRef.current.source === source
    ) {
      return
    }
    const snapshot = createContextualTourInteractionSnapshot({
      id,
      featureInteractions: useAppStore.getState().featureInteractions,
      recordFeatureInteraction,
      recordFeatureInteractionForTour: shouldRecordFeatureInteraction,
      featureInteractionPersisted,
      wasFeaturePreviouslyInteracted
    })
    enabledInteractionSnapshotRef.current = {
      id,
      source,
      // Recording writes featureInteractions; subscribing would retrigger persistence for the same source.
      wasPreviouslyInteracted: snapshot.wasPreviouslyInteracted,
      persisted: snapshot.persisted
    }
  }, [
    enabled,
    featureInteractionPersisted,
    id,
    persistedUIReady,
    recordFeatureInteraction,
    shouldRecordFeatureInteraction,
    source,
    wasFeaturePreviouslyInteracted
  ])

  useEffect(() => {
    // End shown tours through the overlay for a cancellation outcome; pre-render attempts remain retryable.
    if (
      !enabled &&
      activeContextualTourId === id &&
      activeContextualTourSource === source &&
      !activeContextualTourSourceDetached
    ) {
      suppressContextualTour(id, source)
    }
  }, [
    activeContextualTourId,
    activeContextualTourSource,
    activeContextualTourSourceDetached,
    enabled,
    id,
    source,
    suppressContextualTour
  ])

  useEffect(() => {
    return () => {
      const state = useAppStore.getState()
      // Sheets may unmount without an enabled=false render; suppress their active tour during cleanup too.
      if (
        state.activeContextualTourId === id &&
        state.activeContextualTourSource === source &&
        !state.activeContextualTourSourceDetached
      ) {
        state.suppressContextualTour(id, source)
      }
    }
  }, [id, source])

  useEffect(() => {
    if (
      !enabled ||
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      !persistedUIReady ||
      contextualToursAutoEligible !== true ||
      contextualToursOnboardingVisible ||
      contextualToursBlockingSurfaceVisible ||
      heldByStartPage ||
      activeContextualTourId !== null ||
      contextualToursSeenIds.includes(id) ||
      isContextualTourSessionConsumed(
        { contextualToursSeenIds, contextualToursStartedThisSession },
        id
      ) ||
      // Don't watch the page for a tour that can't start.
      isContextualTourStartBlockedByProgress(
        { featureInteractions, contextualToursStartedThisSession },
        id
      )
    ) {
      return
    }

    let frame: number | null = null
    let attempts = 0
    let requestPending = false
    let cancelled = false
    const request = (): void => {
      if (cancelled || frame !== null || requestPending) {
        return
      }
      requestPending = true
      const snapshot = enabledInteractionSnapshotRef.current
      const persisted =
        snapshot?.id === id && snapshot.source === source ? snapshot.persisted : Promise.resolve()
      void shouldRequestContextualTourAfterInteraction({
        id,
        persisted,
        isCancelled: () => cancelled,
        getContextualToursSeenIds: () => useAppStore.getState().contextualToursSeenIds
      }).then((shouldRequest) => {
        requestPending = false
        if (cancelled || !shouldRequest) {
          return
        }
        attempts += 1
        frame = window.requestAnimationFrame(() => {
          frame = null
          const latestSnapshot = enabledInteractionSnapshotRef.current
          if (cancelled || useAppStore.getState().contextualToursSeenIds.includes(id)) {
            return
          }
          requestContextualTour(
            id,
            source,
            latestSnapshot?.id === id && latestSnapshot.source === source
              ? latestSnapshot.wasPreviouslyInteracted
              : hasFeatureInteraction(useAppStore.getState().featureInteractions, id)
          )
        })
      })
    }

    request()
    const timeout = window.setTimeout(request, 250)
    const observer =
      typeof MutationObserver === 'undefined' || !document.body
        ? null
        : new MutationObserver(request)
    observer?.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-hidden', 'class', 'data-contextual-tour-target', 'hidden', 'style']
    })
    // Bound retries for native prompts and async hydration that delay first measurement.
    const interval = window.setInterval(() => {
      if (attempts >= 20) {
        window.clearInterval(interval)
        return
      }
      request()
    }, 500)

    return () => {
      cancelled = true
      if (frame !== null) {
        window.cancelAnimationFrame(frame)
      }
      window.clearTimeout(timeout)
      window.clearInterval(interval)
      observer?.disconnect()
    }
  }, [
    activeContextualTourId,
    contextualToursBlockingSurfaceVisible,
    activeModal,
    heldByStartPage,
    contextualToursAutoEligible,
    contextualToursStartedThisSession,
    contextualToursOnboardingVisible,
    contextualToursSeenIds,
    enabled,
    featureInteractions,
    id,
    persistedUIReady,
    requestContextualTour,
    source
  ])
}
