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

let holder: symbol | null = null

/** One composer at a time holds the read; its loaded catalogs are dropped once no one observes. */
export function claimHarnessWarmUp(owner: symbol): boolean {
  if (holder && holder !== owner) {
    return false
  }
  holder = owner
  return true
}

export function releaseHarnessWarmUp(owner: symbol): void {
  if (holder === owner) {
    holder = null
  }
}

/** Keeps the switcher's agents read while this composer lives, so even a keyboard first open has them. */
export function HarnessSwitcherWarmUp({ harnessSwitch }: { harnessSwitch: HarnessSwitchSource }) {
  const [owner] = useState(() => Symbol('harness-warm-up'))
  const [holding] = useState(() => claimHarnessWarmUp(owner))
  useEffect(() => {
    if (holding) {
      claimHarnessWarmUp(owner)
    }
    return () => releaseHarnessWarmUp(owner)
  }, [owner, holding])
  return holding ? <WarmEntries harnessSwitch={harnessSwitch} /> : null
}

function WarmEntries({ harnessSwitch }: { harnessSwitch: HarnessSwitchSource }) {
  useHarnessSwitcherEntries(harnessSwitch, undefined)
  return null
}
