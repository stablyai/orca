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
 * Opening a picker never starts a stopped WSL distro (E9). Each open re-sends the background probe
 * for a list that failed: a stopped distro refuses it again, and lists the agents once it runs,
 * whichever workspace started it. While the last answer was a failure and no earlier list was kept,
 * this says so, so the picker doesn't claim no agents are installed.
 */
function useLocalAgentListFailure(
  detectionTarget: AgentDetectionTarget | undefined,
  open: boolean,
  /** The picker offers a terminal, which is what starts the distro. */
  terminalOffered: boolean
): { failed: boolean; stoppedReason: string | null } {
  const t = useTranslate()
  const worktreeId = detectionTarget?.kind === 'local' ? detectionTarget.worktreeId : undefined
  const local = detectionTarget?.kind === 'local'
  const failure = useAppStateValue((state) => {
    if (!local) {
      return null
    }
    const { ids, lastAttemptFailed } = state.readLocalAgentInventory(worktreeId)
    if (!lastAttemptFailed || ids?.length !== 0) {
      return null
    }
    return state.readLocalAgentInventoryRefusal(worktreeId) === 'stopped' ? 'stopped' : 'failed'
  })
  useEffect(() => {
    if (!open || !local) {
      return
    }
    const state = useAppStore.getState()
    if (state.readLocalAgentInventory(worktreeId).state === 'failed') {
      // Not a wake: main answers from its leased running read and spawns nothing for a stopped distro.
      void state.ensureDetectedAgents(worktreeId)
    }
  }, [open, local, worktreeId])
  if (failure !== 'stopped') {
    return { failed: failure !== null, stoppedReason: null }
  }
  return {
    failed: true,
    stoppedReason: terminalOffered
      ? t(
          'auto.components.tab.bar.QuickLaunchButton.terminalListWslStopped',
          'This WSL distro is stopped. Open a terminal to start it and list its agents.'
        )
      : t(
          'auto.components.tab.bar.QuickLaunchButton.agentListWslStopped',
          'This WSL distro is stopped. Its agents are listed once it runs.'
        )
  }
}

/** A picker's view of its workspace's agent list: kept across closes, explicit when it failed. */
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
  const { failed, stoppedReason } = useLocalAgentListFailure(
    detectionTarget,
    input.open,
    input.terminalOffered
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
    detectedIds: unresolvedTarget ? [] : failed ? null : (acquired.detectedIds ?? storedIds),
    isLoading: !unresolvedTarget && acquired.isLoading,
    ...(failed ? { detectionFailed: true, hostUnavailableReason: stoppedReason } : {})
  }
}
