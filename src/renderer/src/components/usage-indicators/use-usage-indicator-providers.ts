import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeUsagePercentageDisplay } from '../../../../shared/agent-usage/display/usage-percentage-display'
import {
  pickUsageWindow,
  type UsagePaceColorThresholds,
  type UsageWindowChoice
} from '../../../../shared/agent-usage/display/usage-pace'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { buildStatusBarUsageSettings } from '../status-bar/composition/status-bar-provider-visibility'
import { selectUsageRosterProviders } from '../status-bar/composition/usage-roster-providers'
import { useOwnerUsageRateLimits } from '../status-bar/usage/use-owner-usage-rate-limits'
import { useUsageMachine } from '../status-bar/usage/use-usage-host-options'
import { useResetCountdownClock } from '../status-bar/usage/useResetCountdownClock'
import { useUsagePaceColorThresholds, useUsageWindowChoice } from './usage-indicator-preferences'

export type UsageIndicatorReading = {
  provider: ProviderRateLimits['provider']
  window: RateLimitWindow
}

export type UsageIndicatorState = {
  readings: UsageIndicatorReading[]
  choice: UsageWindowChoice
  thresholds: UsagePaceColorThresholds
  display: ReturnType<typeof normalizeUsagePercentageDisplay>
  now: number
}

/** The status bar's usage providers (same owner, machine pick and visibility), each at the chosen window. */
export function useUsageIndicatorProviders(options?: {
  followMachinePick?: boolean
}): UsageIndicatorState {
  const { readings, choice } = useUsageIndicatorReadings(options)
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const thresholds = useUsagePaceColorThresholds()
  const resets = useMemo(() => readings.map((reading) => reading.window.resetsAt), [readings])
  const now = useResetCountdownClock(resets)
  return { readings, choice, thresholds, display, now }
}

export function useUsageIndicatorReadings(options?: { followMachinePick?: boolean }) {
  const local = useAppStoreKey('rateLimits')
  const usageMachine = useUsageMachine()
  const hostId = options?.followMachinePick === false ? undefined : usageMachine.pickedHostId
  const { rateLimits, remoteOwner } = useOwnerUsageRateLimits(local, hostId, {
    showUsageIndicators: true
  })
  const settings = useAppStoreKey('settings')
  const statusBarItems = useAppStoreKey('statusBarItems')
  const localDetectedAgentIds = useAppStoreKey('detectedAgentIds')
  const choice = useUsageWindowChoice()
  const remoteOwned = remoteOwner !== null
  const isWslOwner = remoteOwner?.wslDistro !== undefined
  const readings = useMemo(() => {
    // PATH detection describes this viewer, not the remote host whose usage is shown.
    const detectedAgentIds = remoteOwned ? null : localDetectedAgentIds
    const usageSettings = buildStatusBarUsageSettings({
      rateLimits,
      settings,
      remoteOwned,
      isWslOwner,
      detectedAgentIds
    })
    const { rosterProviders } = selectUsageRosterProviders({
      rateLimits,
      usageSettings,
      statusBarItems,
      detectedAgentIds,
      disabledTuiAgents: remoteOwned ? undefined : settings?.disabledTuiAgents
    })
    return rosterProviders.flatMap((p) => {
      const window = pickUsageWindow(p, choice)
      return window ? [{ provider: p.provider, window }] : []
    })
  }, [rateLimits, settings, remoteOwned, isWslOwner, localDetectedAgentIds, statusBarItems, choice])
  return { readings, choice }
}
