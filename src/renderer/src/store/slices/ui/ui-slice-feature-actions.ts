import type { UISlice } from './ui-slice-contract'
import {
  mergeFeatureInteractionState,
  mergeContextualTourSeenIds
} from './ui-slice-hydration-values'
import { getContextualTourProgressionForFeatureInteraction } from './ui-slice-contextual-tour-progression'
import { getContextualTourStepIndex } from '../../../../../shared/feature-education/contextual-tours/contextual-tours'
import type { FeatureInteractionState } from '../../../../../shared/feature-education/interactions/feature-interactions'
import { getFeatureTipSeenId } from '../../../../../shared/feature-education/feature-tips'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createUiFeatureActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  return {
    featureTipsSeenIds: [],
    markFeatureTipsSeen: (ids) =>
      set((s) => {
        if (ids.length === 0) {
          return s
        }
        const current = new Set(s.featureTipsSeenIds)
        let changed = false
        for (const id of ids) {
          for (const seenId of [id, getFeatureTipSeenId(id, s.settings?.telemetry)]) {
            if (!current.has(seenId)) {
              current.add(seenId)
              changed = true
            }
          }
        }
        if (!changed) {
          return s
        }
        const next = [...current]
        window.api.ui.set({ featureTipsSeenIds: next }).catch(console.error)
        return { featureTipsSeenIds: next }
      }),
    chatUiLaunchTipVariant: null,
    setChatUiLaunchTipVariant: (variant) => set({ chatUiLaunchTipVariant: variant }),
    featureInteractions: {},
    workspaceBoardUsedBeforeLaunch: null,
    recordFeatureInteraction: (id) => {
      let tourProgression: ReturnType<typeof getContextualTourProgressionForFeatureInteraction> =
        null
      let persistPromise = Promise.resolve()
      set((s) => {
        if (!s.persistedUIReady) {
          return s
        }
        tourProgression = getContextualTourProgressionForFeatureInteraction(s, id)
        const existing = s.featureInteractions[id]
        const next: FeatureInteractionState = {
          ...s.featureInteractions,
          [id]: {
            firstInteractedAt: existing?.firstInteractedAt ?? Date.now(),
            interactionCount: (existing?.interactionCount ?? 0) + 1
          }
        }
        if (typeof window !== 'undefined') {
          const recordInteraction = window.api.ui.recordFeatureInteraction
          const persist = recordInteraction
            ? recordInteraction(id).then((ui) => {
                set((current) => ({
                  featureInteractions: mergeFeatureInteractionState(
                    current.featureInteractions,
                    ui.featureInteractions
                  ),
                  contextualToursSeenIds: mergeContextualTourSeenIds(
                    current.contextualToursSeenIds,
                    ui.contextualToursSeenIds
                  )
                }))
              })
            : window.api.ui.set({ featureInteractions: next })
          persistPromise = persist.catch(console.error)
        }
        if (tourProgression === 'reveal-sidebar-and-advance') {
          // Why: split can fire from keyboard/menu with the sidebar closed, but the next tour target lives in the sidebar.
          return {
            featureInteractions: next,
            sidebarOpen: true,
            activeContextualTourStepIndex: getContextualTourStepIndex(
              'workspace-agent-sessions',
              'agent-sessions-parallel'
            )
          }
        }
        if (tourProgression === 'reveal-sidebar') {
          return { featureInteractions: next, sidebarOpen: true }
        }
        if (tourProgression === 'advance-to-next-step') {
          return {
            featureInteractions: next,
            activeContextualTourStepIndex: s.activeContextualTourStepIndex + 1
          }
        }
        return { featureInteractions: next }
      })
      if (tourProgression === 'complete') {
        get().completeContextualTour()
      } else if (tourProgression === 'advance') {
        get().advanceContextualTour()
      }
      return persistPromise
    }
  }
}
