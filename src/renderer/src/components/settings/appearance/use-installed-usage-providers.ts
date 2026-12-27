import { useMemo } from 'react'
import { listedAgentIds } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import { agentDetectionTargetForHost } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import {
  useDetectedAgents,
  type UseDetectedAgentsResult
} from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { useAgentMenuLaunchFacts } from '@/lib/agent-session/launch/routing/agent-menu-launch-facts'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { hasUsageProviderSettingsForProvider } from '../../status-bar/composition/status-bar-provider-visibility'
import { useStatusBarUsageView } from '../../status-bar/usage/status-bar-usage-view'
import { useUsageMachine } from '../../status-bar/usage/use-usage-host-options'
import {
  USAGE_STATUS_BAR_PROVIDER_AGENTS,
  isUsageStatusBarProvider,
  type UsageStatusBarToggleEntry
} from './AppearanceStatusBarToggles'
import type { StatusBarToggleEntry } from './status-bar-toggle-entry'

const isSettled = (list: UseDetectedAgentsResult): boolean =>
  list.detectedIds !== null || list.detectionFailed || list.needsServerUpdate

export function useInstalledUsageProviders(toggles: readonly StatusBarToggleEntry[]) {
  const desktopSettings = useAppStoreKey('settings')
  const { shownHostId } = useUsageMachine(false)
  const hostId = shownHostId ?? undefined
  const facts = useAgentMenuLaunchFacts({ kind: 'floating', executionHostId: hostId })
  const target = useMemo(() => agentDetectionTargetForHost(hostId), [hostId])
  // Status bar Refresh updates only the enabled list; only the complete list has disabled agents.
  const enabled = useDetectedAgents(target, 'enabled', undefined, false)
  const complete = useDetectedAgents(target, 'all', undefined, false)
  const { settings, pending } = useHostAgentMenuSettings(
    shownHostId ? facts : null,
    desktopSettings,
    true,
    false
  )
  const disabled = settings?.disabledTuiAgents
  const enabledIds = enabled.detectedIds
  const completeIds = complete.detectedIds
  const usageSettings = useStatusBarUsageView()?.usageSettings
  const isDetecting = !isSettled(enabled) || !isSettled(complete)
  const noneDetected = !isDetecting && !enabledIds?.length && !completeIds?.length
  const providers = useMemo(() => {
    if (isDetecting) {
      return []
    }
    return toggles.filter(
      (toggle): toggle is UsageStatusBarToggleEntry =>
        isUsageStatusBarProvider(toggle.id) &&
        // Disabled agents and CLI-less sign-ins can still show a meter, so both keep their checkbox.
        (USAGE_STATUS_BAR_PROVIDER_AGENTS[toggle.id].some(
          (agent) => enabledIds?.includes(agent) || completeIds?.includes(agent)
        ) ||
          hasUsageProviderSettingsForProvider(toggle.id, usageSettings))
    )
  }, [isDetecting, enabledIds, completeIds, usageSettings, toggles])
  const enabledProviders = useMemo(() => {
    if (pending) {
      return []
    }
    const listed = new Set(listedAgentIds({ detected: enabledIds, disabled }))
    return providers.filter(({ id }) =>
      USAGE_STATUS_BAR_PROVIDER_AGENTS[id].some((agent) => listed.has(agent))
    )
  }, [pending, enabledIds, disabled, providers])

  return {
    providers,
    enabledProviders,
    isDetecting,
    noAgentsDetected: noneDetected && providers.length === 0
  }
}
