import { useCallback, useLayoutEffect } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isTelemetryInstallId,
  parseOnboardingAgentSurfaceCohort
} from '../../../../shared/telemetry/telemetry-settings-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

export type OnboardingSettingsHydrationUpdate = {
  settingsHydrated: boolean
  theme?: GlobalSettings['theme']
  selectedAgent?: TuiAgent
}

export function resolveOnboardingSettingsHydration({
  settings,
  settingsHydrated,
  themeInteracted,
  agentInteracted,
  currentTheme,
  currentAgent
}: {
  settings: GlobalSettings | null
  settingsHydrated: boolean
  themeInteracted: boolean
  agentInteracted: boolean
  currentTheme: GlobalSettings['theme']
  currentAgent: TuiAgent | null
}): OnboardingSettingsHydrationUpdate | null {
  if (!settings || settingsHydrated) {
    return null
  }

  const update: OnboardingSettingsHydrationUpdate = {
    settingsHydrated: true
  }

  if (!themeInteracted && currentTheme !== settings.theme) {
    update.theme = settings.theme
  }

  const settingsAgent =
    settings.defaultTuiAgent && settings.defaultTuiAgent !== 'blank'
      ? settings.defaultTuiAgent
      : null
  if (!agentInteracted && settingsAgent !== null && currentAgent !== settingsAgent) {
    update.selectedAgent = settingsAgent
  }

  return update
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
  return { isTreatment, waitingForSettings: isTreatment && !settingsAvailable, canNavigate }
}
