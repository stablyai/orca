import { useMemo } from 'react'
import { listedAgentIds } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import { agentDetectionTargetForHost } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { useAgentMenuLaunchFacts } from '@/lib/agent-session/launch/routing/agent-menu-launch-facts'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useStatusBarUsageView } from '../../status-bar/usage/status-bar-usage-view'
import { useUsageMachine } from '../../status-bar/usage/use-usage-host-options'
import {
  USAGE_STATUS_BAR_PROVIDER_AGENTS,
  isUsageStatusBarProvider,
  type UsageStatusBarToggleEntry
} from './AppearanceStatusBarToggles'
import type { StatusBarToggleEntry } from './status-bar-toggle-entry'

export function useInstalledUsageProviders(toggles: readonly StatusBarToggleEntry[]) {
  const desktopSettings = useAppStoreKey('settings')
  const { shownHostId } = useUsageMachine(false)
  const hostId = shownHostId ?? undefined
  const facts = useAgentMenuLaunchFacts({ kind: 'floating', executionHostId: hostId })
  const target = useMemo(() => agentDetectionTargetForHost(hostId), [hostId])
  const { detectedIds, detectionFailed, needsServerUpdate } = useDetectedAgents(
    target,
    'enabled',
    undefined,
    false
  )
  const { settings, pending } = useHostAgentMenuSettings(
    shownHostId ? facts : null,
    desktopSettings,
    true,
    false
  )
  const usageView = useStatusBarUsageView()
  const nothingDetected =
    detectedIds === null ? detectionFailed || needsServerUpdate : detectedIds.length === 0
  const isDetecting = !nothingDetected && (detectedIds === null || pending)
  const enabledAgents = new Set(
    listedAgentIds({ detected: detectedIds, disabled: settings?.disabledTuiAgents })
  )
  // A sign-in can show a meter without an enabled agent.
  const meterIds = new Set(usageView?.availableUsageProviders.map(({ provider }) => provider))
  const usageToggles = isDetecting
    ? []
    : toggles.filter((toggle): toggle is UsageStatusBarToggleEntry =>
        isUsageStatusBarProvider(toggle.id)
      )
  const isAgentEnabled = ({ id }: UsageStatusBarToggleEntry): boolean =>
    USAGE_STATUS_BAR_PROVIDER_AGENTS[id].some((agent) => enabledAgents.has(agent))
  const providers = usageToggles.filter(
    (toggle) => isAgentEnabled(toggle) || meterIds.has(toggle.id)
  )

  return {
    providers,
    enabledProviders: usageToggles.filter(isAgentEnabled),
    isDetecting,
    noAgentsDetected: nothingDetected && providers.length === 0
  }
}
