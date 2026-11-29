import { useCallback, useState } from 'react'
import { useAppStore } from '@/store/index'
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

export function useOnboardingSettingsGate(settings: GlobalSettings | null) {
  const telemetry = settings?.telemetry
  const hydratedTreatment =
    isTelemetryInstallId(telemetry?.installId) &&
    parseOnboardingAgentSurfaceCohort(telemetry?.onboardingAgentSurfaceCohort) === 'treatment'
  const [lastHydratedTreatment, setLastHydratedTreatment] = useState(hydratedTreatment)
  if (settings && lastHydratedTreatment !== hydratedTreatment) {
    setLastHydratedTreatment(hydratedTreatment)
  }
  const isTreatment = settings ? hydratedTreatment : lastHydratedTreatment
  const waitingForSettings = isTreatment && !settings
  // Check the store at action time in case the previous confirmation is still mounted.
  const canNavigate = useCallback(
    () => !isTreatment || useAppStore.getState().settings != null,
    [isTreatment]
  )
  return { isTreatment, waitingForSettings, canNavigate }
}
