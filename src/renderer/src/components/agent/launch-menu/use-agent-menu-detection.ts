import { useEffect } from 'react'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AgentDetectionTarget,
  UseDetectedAgentsResult
} from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { readDetectedAgentsForTarget } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'

/** One background refresh per workspace per cooldown, so re-opening the picker can't probe-storm. */
const LOCAL_PICKER_REFRESH_COOLDOWN_MS = 20_000
const lastLocalPickerRefreshAt = new Map<string, number>()

/** Test seam: the cooldown map is module state shared across mounts. */
export function resetLocalPickerRefreshCooldownForTests(): void {
  lastLocalPickerRefreshAt.clear()
}

/**
 * Opening a picker never starts a stopped WSL distro (E9). Each open re-sends the background probe
 * for a list the gate refused: it is refused again while the distro is stopped, and lists the
 * agents once it runs, whichever workspace started it. While WSL says the distro is stopped and no
 * earlier list was kept, this returns why, so the picker doesn't claim no agents are installed.
 */
function useWslStoppedAgentListReason(
  detectionTarget: AgentDetectionTarget | undefined,
  open: boolean,
  /** The picker offers a terminal, which is what starts the distro. */
  terminalOffered: boolean
): string | null {
  const t = useTranslate()
  const worktreeId = detectionTarget?.kind === 'local' ? detectionTarget.worktreeId : undefined
  const local = detectionTarget?.kind === 'local'
  const stopped = useAppStateValue((state) => {
    if (!local) {
      return false
    }
    const outcome = state.readLocalAgentInventory(worktreeId)
    return (
      outcome.state === 'failed' &&
      outcome.ids?.length === 0 &&
      state.readLocalAgentInventoryRefusal(worktreeId) === 'stopped'
    )
  })
  useEffect(() => {
    if (!open || !local) {
      return
    }
    const state = useAppStore.getState()
    if (state.readLocalAgentInventoryRefusal(worktreeId) !== null) {
      // Not a wake: main answers from its leased running read and spawns nothing for a stopped distro.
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
}): UseDetectedAgentsResult {
  const { acquired, detectionTarget, unresolvedTarget } = input
  // Closing the menu or leaving the workspace must not erase the known inventory.
  const storedIds = useAppStateValue((state) =>
    detectionTarget ? readDetectedAgentsForTarget(state, detectionTarget) : null
  )
  const stoppedReason = useWslStoppedAgentListReason(
    detectionTarget,
    input.open,
    input.terminalOffered
  )
  const worktreeId = detectionTarget?.kind === 'local' ? detectionTarget.worktreeId : undefined
  const local = detectionTarget?.kind === 'local'
  // A cached local list may predate a CLI installed after Orca started: opening the picker
  // background-refreshes it once per cooldown. The refresh keeps the old list while it runs
  // and never passes wake/user-initiated options, so a stopped WSL distro stays stopped (E9).
  useEffect(() => {
    if (!input.open || !local || unresolvedTarget) {
      return
    }
    const state = useAppStore.getState()
    if (state.readLocalAgentInventoryRefusal(worktreeId) !== null) {
      return
    }
    const last = lastLocalPickerRefreshAt.get(worktreeId ?? '') ?? 0
    if (Date.now() - last < LOCAL_PICKER_REFRESH_COOLDOWN_MS) {
      return
    }
    lastLocalPickerRefreshAt.set(worktreeId ?? '', Date.now())
    void state.refreshDetectedAgents(worktreeId)
  }, [input.open, local, unresolvedTarget, worktreeId])
  return {
    ...acquired,
    detectedIds: unresolvedTarget ? [] : stoppedReason ? null : (acquired.detectedIds ?? storedIds),
    isLoading: !unresolvedTarget && acquired.isLoading,
    ...(stoppedReason ? { detectionFailed: true, hostUnavailableReason: stoppedReason } : {})
  }
}
