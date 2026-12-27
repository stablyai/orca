import { useMemo } from 'react'
import { agentDetectionTargetForHost } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { hasUsageProviderSettingsForProvider } from '../../status-bar/composition/status-bar-provider-visibility'
import { useStatusBarUsageView } from '../../status-bar/usage/status-bar-usage-view'
import { useUsageMachine } from '../../status-bar/usage/use-usage-host-options'
import {
  USAGE_STATUS_BAR_PROVIDER_AGENTS,
  isUsageStatusBarProvider,
  type UsageStatusBarToggleEntry
} from './AppearanceStatusBarToggles'
import type { StatusBarToggleEntry } from './status-bar-toggle-entry'

export function useInstalledUsageProviders(toggles: readonly StatusBarToggleEntry[]) {
  const { shownHostId } = useUsageMachine(false)
  const hostId = shownHostId ?? undefined
  const target = useMemo(() => agentDetectionTargetForHost(hostId), [hostId])
  const { detectedIds, detectionFailed, needsServerUpdate } = useDetectedAgents(
    target,
    'all',
    undefined,
    false
  )
  const usageSettings = useStatusBarUsageView()?.usageSettings
  const noneDetected =
    detectedIds === null ? detectionFailed || needsServerUpdate : detectedIds.length === 0
  const isDetecting = !noneDetected && detectedIds === null
  const providers = useMemo(() => {
    if (isDetecting) {
      return []
    }
    return toggles.filter(
      (toggle): toggle is UsageStatusBarToggleEntry =>
        isUsageStatusBarProvider(toggle.id) &&
        // Disabled agents and CLI-less sign-ins can still show a meter, so both keep their checkbox.
        (USAGE_STATUS_BAR_PROVIDER_AGENTS[toggle.id].some((agent) =>
          detectedIds?.includes(agent)
        ) ||
          hasUsageProviderSettingsForProvider(toggle.id, usageSettings))
    )
  }, [isDetecting, detectedIds, usageSettings, toggles])

  return { providers, isDetecting, noAgentsDetected: noneDetected && providers.length === 0 }
}
