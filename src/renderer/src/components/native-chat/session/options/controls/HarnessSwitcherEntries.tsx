import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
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

// Shown composers, in mount order; the first holds the read, the next takes it when it leaves.
const owners: symbol[] = []
const ownerListeners = new Set<() => void>()
const subscribeOwners = (listener: () => void) => {
  ownerListeners.add(listener)
  return () => ownerListeners.delete(listener)
}
export const harnessWarmUpHolder = (): symbol | null => owners[0] ?? null

/** Registers a shown composer for the warm read; returns its release. */
export function registerHarnessWarmUp(owner: symbol): () => void {
  owners.push(owner)
  ownerListeners.forEach((listener) => listener())
  return () => {
    owners.splice(owners.indexOf(owner), 1)
    ownerListeners.forEach((listener) => listener())
  }
}

/** Keeps the switcher's agents read while a composer is shown, so even a keyboard first open has them. */
export function HarnessSwitcherWarmUp({ harnessSwitch }: { harnessSwitch: HarnessSwitchSource }) {
  const shown = useAppStateViewActive()
  const [owner] = useState(() => Symbol('harness-warm-up'))
  // Registered on commit, so an abandoned render holds nothing; a hidden chat gives it up.
  useEffect(() => (shown ? registerHarnessWarmUp(owner) : undefined), [shown, owner])
  const holder = useSyncExternalStore(subscribeOwners, harnessWarmUpHolder)
  return holder === owner ? <WarmEntries harnessSwitch={harnessSwitch} /> : null
}

function WarmEntries({ harnessSwitch }: { harnessSwitch: HarnessSwitchSource }) {
  useHarnessSwitcherEntries(harnessSwitch, undefined)
  return null
}
