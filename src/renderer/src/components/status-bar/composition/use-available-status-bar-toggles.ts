import { useAppStore } from '../../../store/index'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isStatusBarItemAvailable, isZcodeStatusBarItemAvailable } from './status-bar-agent-gating'

/** Keep CLI toggles visible until detection proves their agent missing. */
export function useAvailableStatusBarToggles<T extends { id: StatusBarItem }>(
  toggles: readonly T[]
): T[] {
  const detectedAgentIds = useAppStore((s) => s.detectedAgentIds)
  const zcodePlanApiKeyConfigured = useAppStore((s) => s.rateLimits.zcodePlanApiKeyConfigured)
  return toggles.filter((t) =>
    t.id === 'zcode'
      ? isZcodeStatusBarItemAvailable(detectedAgentIds, zcodePlanApiKeyConfigured)
      : isStatusBarItemAvailable(t.id, detectedAgentIds)
  )
}
