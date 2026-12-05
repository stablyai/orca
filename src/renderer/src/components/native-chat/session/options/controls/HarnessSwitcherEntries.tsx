import { useEffect, useMemo, useState } from 'react'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useAgentMenuObservation } from '../../../../agent/launch-menu/use-new-tab-agent-menu-rows'
import { useAgentLaunchPickerInventory } from '../../../../agent/use-agent-launch-picker-inventory'
import { agentMenuRowSupportsChat } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

type HarnessSwitchSource = Pick<
  NativeChatHarnessSwitchControl,
  'worktreeId' | 'target' | 'activeAgent' | 'selectedAgent'
>

/** The switcher's agents and their models, read as the launch picker reads them. */
export function useHarnessSwitcherEntries(
  harnessSwitch: HarnessSwitchSource,
  paneAgent: AgentPickerEntry['agent'] | undefined
): AgentPickerEntry[] {
  const worktreeTarget = useAgentDetectionTargetForWorktree(harnessSwitch.worktreeId ?? null)
  const fallbackTarget = useMemo(() => {
    if (harnessSwitch.worktreeId) {
      return undefined
    }
    if (harnessSwitch.target?.kind === 'environment') {
      return { kind: 'runtime' as const, environmentId: harnessSwitch.target.environmentId }
    }
    return { kind: 'local' as const }
  }, [harnessSwitch.worktreeId, harnessSwitch.target])
  const observation = useAgentMenuObservation(
    harnessSwitch.worktreeId ?? null,
    true,
    worktreeTarget ?? fallbackTarget,
    { wakeOnOpen: true }
  )
  // Terminal-only agents are dropped before inventory so they start no catalog reads.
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
  return useAgentLaunchPickerInventory(harnessSwitch.worktreeId, chatModel, true, paneAgent)
}

let warmed = false

/** Reads the switcher's agents once per app session, so even a keyboard first open has them. */
export function HarnessSwitcherWarmUp({ harnessSwitch }: { harnessSwitch: HarnessSwitchSource }) {
  const [warming, setWarming] = useState(() => {
    const first = !warmed
    warmed = true
    return first
  })
  return warming ? <WarmEntries harnessSwitch={harnessSwitch} onSettled={setWarming} /> : null
}

function WarmEntries({
  harnessSwitch,
  onSettled
}: {
  harnessSwitch: HarnessSwitchSource
  onSettled: (warming: false) => void
}) {
  const entries = useHarnessSwitcherEntries(harnessSwitch, undefined)
  const settled = entries.length > 0 && entries.every((entry) => entry.catalogRead !== 'pending')
  useEffect(() => {
    if (settled) {
      onSettled(false)
    }
  }, [settled, onSettled])
  return null
}
