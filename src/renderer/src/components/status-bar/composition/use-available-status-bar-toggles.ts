import { useAppStore } from '../../../store/index'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isStatusBarItemAvailable } from './status-bar-agent-gating'

/** Local detection can only rule out a CLI when there are no remote environments. */
export function useAvailableStatusBarToggles<T extends { id: StatusBarItem }>(
  toggles: readonly T[]
): T[] {
  const detectedAgentIds = useAppStore((s) => s.detectedAgentIds)
  const hasRemoteEnvironments = useAppStore((s) => s.runtimeEnvironments.length > 0)
  return toggles.filter(
    (t) => hasRemoteEnvironments || isStatusBarItemAvailable(t.id, detectedAgentIds)
  )
}
