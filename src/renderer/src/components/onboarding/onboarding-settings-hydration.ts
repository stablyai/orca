import { useCallback, useLayoutEffect, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isTelemetryInstallId,
  parseOnboardingAgentSurfaceCohort
} from '#shared/telemetry/telemetry-settings-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

/** The settings, only on the render where they arrive in a flow that opened without them. */
export function useArrivingSettings(settings: GlobalSettings | null): GlobalSettings | null {
  const [arrived, setArrived] = useState(settings != null)
  if (!settings || arrived) {
    return null
  }
  setArrived(true)
  return settings
}

// A profile switch relaunches the renderer. Keep committed identity through flow remounts,
// and bind it to the first active profile ID if settings arrived before profile metadata.
let rendererProfileCohort: { profileId: string | null; isTreatment: boolean } | undefined

function matchesRendererProfile(profileId: string | null): boolean {
  return rendererProfileCohort?.profileId == null || rendererProfileCohort.profileId === profileId
}

export function useOnboardingSettingsGate(settings: GlobalSettings | null) {
  const profileId = useAppStoreKey('activeOrcaProfileId')
  const settingsAvailable = settings !== null
  const telemetry = settings?.telemetry
  const hydratedTreatment =
    isTelemetryInstallId(telemetry?.installId) &&
    parseOnboardingAgentSurfaceCohort(telemetry?.onboardingAgentSurfaceCohort) === 'treatment'
  const isTreatment =
    matchesRendererProfile(profileId) &&
    (settingsAvailable ? hydratedTreatment : rendererProfileCohort?.isTreatment === true)
  useLayoutEffect(() => {
    if (matchesRendererProfile(profileId) && (settingsAvailable || rendererProfileCohort)) {
      rendererProfileCohort = { profileId, isTreatment }
    }
  }, [isTreatment, profileId, settingsAvailable])

  // Check the store at action time in case the previous confirmation is still mounted.
  const canNavigate = useCallback(() => {
    const current = useAppStore.getState()
    return (
      !isTreatment ||
      (current.settings !== null && matchesRendererProfile(current.activeOrcaProfileId))
    )
  }, [isTreatment])
  return { waitingForSettings: isTreatment && !settingsAvailable, canNavigate }
}
