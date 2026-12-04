import { useMemo } from 'react'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useAgentMenuObservation } from '../../../../agent/launch-menu/use-new-tab-agent-menu-rows'
import { useAgentLaunchPickerInventory } from '../../../../agent/use-agent-launch-picker-inventory'
import { agentMenuRowSupportsChat } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

export type HarnessSwitcherEntries = {
  entries: AgentPickerEntry[]
  agentOrder: readonly string[] | undefined
  settled: boolean
}

/** The switcher's agents and their models, read as the open picker reads them. */
export function useHarnessSwitcherEntries(
  harnessSwitch: Pick<
    NativeChatHarnessSwitchControl,
    'worktreeId' | 'target' | 'activeAgent' | 'selectedAgent'
  >,
  paneAgent: TuiAgent | null,
  wakeOnOpen: boolean
): HarnessSwitcherEntries {
  const worktreeDetectionTarget = useAgentDetectionTargetForWorktree(
    harnessSwitch.worktreeId ?? null
  )
  const fallbackDetectionTarget = useMemo(() => {
    if (harnessSwitch.worktreeId) {
      return undefined
    }
    if (harnessSwitch.target?.kind === 'environment') {
      return { kind: 'runtime' as const, environmentId: harnessSwitch.target.environmentId }
    }
    return { kind: 'local' as const }
  }, [harnessSwitch.worktreeId, harnessSwitch.target])
  const detectionTarget = worktreeDetectionTarget ?? fallbackDetectionTarget
  const observation = useAgentMenuObservation(
    harnessSwitch.worktreeId ?? null,
    true,
    detectionTarget,
    { wakeOnOpen }
  )
  const chatModel = useMemo(
    () =>
      observation.model.state === 'settled'
        ? {
            ...observation.model,
            rows: observation.model.rows.filter(
              (row) =>
                agentMenuRowSupportsChat(row) ||
                row.agent === harnessSwitch.selectedAgent ||
                row.agent === harnessSwitch.activeAgent
            )
          }
        : observation.model,
    [observation.model, harnessSwitch.activeAgent, harnessSwitch.selectedAgent]
  )
  const observedEntries = useAgentLaunchPickerInventory(
    harnessSwitch.worktreeId,
    chatModel,
    true,
    // The running agent's pane lists its session's own models, so its catalog takes no priority slot.
    paneAgent && paneAgent !== harnessSwitch.activeAgent ? paneAgent : undefined
  )
  const agentOrder = useMemo(
    () =>
      observation.model.state === 'settled'
        ? observation.model.rows.map((row) => row.agent)
        : undefined,
    [observation.model]
  )
  const settled = observation.model.state === 'settled'
  const entries = useMemo(() => (settled ? observedEntries : []), [settled, observedEntries])
  return { entries, agentOrder, settled }
}
