import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'

/**
 * Opening a picker never starts a stopped WSL distro (E9). When the distro refused the agent list
 * and no earlier list was kept, this says why, so the menu doesn't claim no agents are installed.
 * Null when the list is known, pending, or failed for another reason.
 */
export function useWslStoppedAgentListReason(
  detectionTarget: AgentDetectionTarget | undefined
): string | null {
  const t = useTranslate()
  const stopped = useAppStateValue((state) => {
    if (detectionTarget?.kind !== 'local') {
      return false
    }
    const outcome = state.readLocalAgentInventory(detectionTarget.worktreeId)
    return (
      outcome.state === 'failed' &&
      outcome.ids?.length === 0 &&
      state.isLocalAgentInventoryRefused(detectionTarget.worktreeId)
    )
  })
  return stopped
    ? t(
        'auto.components.tab.bar.QuickLaunchButton.terminalListWslStopped',
        'This WSL distro is stopped. Open a terminal to start it and list its agents.'
      )
    : null
}
