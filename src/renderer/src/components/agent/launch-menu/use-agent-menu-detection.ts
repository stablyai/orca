import { useEffect } from 'react'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AgentDetectionTarget,
  UseDetectedAgentsResult
} from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { readDetectedAgentsForTarget } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'

/**
 * Opening a picker never starts a stopped WSL distro. Each open re-sends the background probe
 * for a list the gate refused: it is refused again while the distro is stopped, and lists the
 * agents once it runs, whichever workspace started it. While WSL says the distro is stopped and no
 * earlier list was kept, this returns why, so the picker doesn't claim no agents are installed.
 */
function useWslStoppedAgentListReason(
  detectionTarget: AgentDetectionTarget | undefined,
  open: boolean,
  /** The picker offers a terminal, which is what starts the distro. */
  terminalOffered: boolean,
  /** An explicit refresh may start the distro, so it shows as loading; a passive re-ask keeps the line. */
  refreshing: boolean
): string | null {
  const t = useTranslate()
  const worktreeId = detectionTarget?.kind === 'local' ? detectionTarget.worktreeId : undefined
  const local = detectionTarget?.kind === 'local'
  const stopped = useAppStateValue((state) => {
    return (
      local &&
      !refreshing &&
      state.readLocalAgentInventory(worktreeId).ids?.length === 0 &&
      state.readLocalAgentInventoryRefusal(worktreeId) === 'stopped'
    )
  })
  useEffect(() => {
    if (!open || !local) {
      return
    }
    const state = useAppStore.getState()
    if (state.readLocalAgentInventoryRefusal(worktreeId) !== null) {
      // Not a wake: main lists the running distros again, which starts none.
      void state.ensureDetectedAgents(worktreeId)
    }
  }, [open, local, worktreeId])
  if (!stopped) {
    return null
  }
  return terminalOffered
    ? t(
        'auto.components.tab.bar.QuickLaunchButton.terminalListWslStopped',
        'This WSL distro is stopped. Open a terminal to start it and list its agents.'
      )
    : t(
        'auto.components.tab.bar.QuickLaunchButton.agentListWslStopped',
        'This WSL distro is stopped. Its agents are listed once it runs.'
      )
}

/** A picker's view of its workspace's agent list: kept across closes, explicit when the distro is stopped. */
export function useAgentMenuDetection(input: {
  acquired: UseDetectedAgentsResult
  detectionTarget: AgentDetectionTarget | undefined
  /** No owner yet: no agents to offer; a later owner publication resumes normal detection. */
  unresolvedTarget: boolean
  open: boolean
  terminalOffered: boolean
  revalidateStaleInventory?: boolean
}): UseDetectedAgentsResult {
  const { acquired, detectionTarget, unresolvedTarget } = input
  // Closing the menu or leaving the workspace must not erase the known inventory.
  const storedIds = useAppStateValue((state) =>
    detectionTarget ? readDetectedAgentsForTarget(state, detectionTarget) : null
  )
  const stoppedReason = useWslStoppedAgentListReason(
    detectionTarget,
    input.open,
    input.terminalOffered,
    acquired.isRefreshing
  )
  const worktreeId = detectionTarget?.kind === 'local' ? detectionTarget.worktreeId : undefined
  const local = detectionTarget?.kind === 'local'
  const revalidateStale = input.revalidateStaleInventory !== false
  useEffect(() => {
    if (!input.open || !local || unresolvedTarget || !revalidateStale) {
      return
    }
    void useAppStore.getState().refreshDetectedAgentsIfStale(worktreeId)
  }, [input.open, local, unresolvedTarget, revalidateStale, worktreeId])
  return {
    ...acquired,
    detectedIds: unresolvedTarget ? [] : stoppedReason ? null : (acquired.detectedIds ?? storedIds),
    isLoading: !unresolvedTarget && acquired.isLoading,
    ...(stoppedReason ? { detectionFailed: true, hostUnavailableReason: stoppedReason } : {})
  }
}
