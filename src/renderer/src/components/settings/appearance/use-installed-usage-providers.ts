import { useMemo } from 'react'
import { listedAgentIds } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import { agentDetectionTargetForHost } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { useAgentMenuLaunchFacts } from '@/lib/agent-session/launch/routing/agent-menu-launch-facts'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
  const noAgentsDetected =
    detectedIds === null ? detectionFailed || needsServerUpdate : detectedIds.length === 0
  const isDetecting = !noAgentsDetected && (detectedIds === null || pending)
  const disabled = settings?.disabledTuiAgents
  const providers = useMemo(() => {
    if (isDetecting || noAgentsDetected || !detectedIds) {
      return []
    }
    const enabled = new Set(listedAgentIds({ detected: detectedIds, disabled }))
    return toggles.filter(
      (toggle): toggle is UsageStatusBarToggleEntry =>
        isUsageStatusBarProvider(toggle.id) &&
        USAGE_STATUS_BAR_PROVIDER_AGENTS[toggle.id].some((agent) => enabled.has(agent))
    )
  }, [isDetecting, noAgentsDetected, detectedIds, disabled, toggles])

  return { providers, isDetecting, noAgentsDetected }
}
