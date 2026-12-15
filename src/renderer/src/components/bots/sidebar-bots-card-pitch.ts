import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import {
  selectOnboardingSettled,
  selectProactiveSurfaceBusy
} from '@/store/onboarding/onboarding-settled-gate'
import { selectRailPageHidesWorkspaceList } from '@/components/app-rail/app-rail-layout'

// Keeps the full card for the launch that pitched it, after its seen mark lands.
let pitchedThisLaunch = false

/**
 * Whether the Bots empty state shows its full "Your AI teammate" card. The card and the Bots feature tip
 * pitch the same thing, so whichever shows first marks the tip seen and the other stays quiet.
 */
export function useSidebarBotsCardPitch(): boolean {
  const settled = useAppStoreFields(
    ['persistedUIReady', 'onboardingSettled'],
    selectOnboardingSettled
  )
  const hiddenByRailPage = useAppStoreFields(
    ['settings', 'activeView'],
    selectRailPageHidesWorkspaceList
  )
  const proactiveSurfaceBusy = useAppStoreFields(
    ['activeContextualTourId', 'activeModal', 'contextualToursOnboardingVisible'],
    selectProactiveSurfaceBusy
  )
  const tipSeen = useAppStoreKey('featureTipsSeenIds', (ids) => ids.includes('bots-teammate'))
  const pitch =
    settled && (pitchedThisLaunch || (!tipSeen && !hiddenByRailPage && !proactiveSurfaceBusy))
  useEffect(() => {
    if (pitch && !tipSeen && !useAppStore.getState().featureTipsSeenIds.includes('bots-teammate')) {
      pitchedThisLaunch = true
      appStoreActions.markFeatureTipsSeen(['bots-teammate'])
    }
  }, [pitch, tipSeen])
  return pitch
}

export function resetSidebarBotsCardPitchForTest(): void {
  pitchedThisLaunch = false
}
