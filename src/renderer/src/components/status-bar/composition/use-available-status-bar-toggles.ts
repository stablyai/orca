import { useAppStore } from '../../../store/index'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isStatusBarItemAvailable } from './status-bar-agent-gating'
import { isAntigravityStatusBarAvailable } from './status-bar-provider-visibility'

/** Keep CLI toggles visible until detection proves their agent missing. */
export function useAvailableStatusBarToggles<T extends { id: StatusBarItem }>(
  toggles: readonly T[]
): T[] {
  const detectedAgentIds = useAppStore((s) => s.detectedAgentIds)
  const antigravityUsageEnabled = useAppStore((s) => s.settings?.antigravityUsageEnabled === true)
  const antigravity = useAppStore((s) => s.rateLimits.antigravity)
  return toggles.filter((t) =>
    t.id === 'antigravity'
      ? isAntigravityStatusBarAvailable({
          cliAvailable: isStatusBarItemAvailable('antigravity', detectedAgentIds),
          remoteOwned: false,
          antigravityUsageEnabled,
          antigravity
        })
      : isStatusBarItemAvailable(t.id, detectedAgentIds)
  )
}
