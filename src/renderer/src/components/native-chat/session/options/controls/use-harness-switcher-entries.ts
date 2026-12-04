import { useLayoutEffect, useMemo } from 'react'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { useAgentMenuObservation } from '../../../../agent/launch-menu/use-new-tab-agent-menu-rows'
import { useAgentLaunchPickerInventory } from '../../../../agent/use-agent-launch-picker-inventory'
import { agentMenuRowSupportsChat } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import {
  lastShownEntriesFor,
  rememberLastShownEntries,
  withLastShownEntries
} from './native-chat-harness-switcher-opening'

export type HarnessSwitcherEntries = {
  entries: AgentPickerEntry[]
  agentOrder: readonly string[] | undefined
  settled: boolean
}

/**
 * The switcher's agents and their models, read as the open picker reads them. Each settled read is
 * kept per workspace, so a later picker (or one warmed before the first click) shows it at once.
 */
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
    // The running agent's pane opens on its session list, so its catalog takes no priority slot.
    paneAgent && paneAgent !== harnessSwitch.activeAgent ? paneAgent : undefined
  )
  const agentOrder = useMemo(
    () =>
      observation.model.state === 'settled'
        ? observation.model.rows.map((row) => row.agent)
        : undefined,
    [observation.model]
  )
  // Why the target: one worktree ID can name workspaces on two hosts with different agents.
  const cacheKey = JSON.stringify([
    harnessSwitch.target ?? null,
    harnessSwitch.worktreeId ?? null,
    detectionTarget ?? null
  ])
  const settled = observation.model.state === 'settled'
  const context =
    observation.model.state === 'settled' ? observation.model.pickerContext : undefined
  // Why: a re-paired host or another runtime can list other models under the same workspace.
  const scope = settled
    ? JSON.stringify([
        context?.key ?? null,
        context?.pairingRevision ?? null,
        context?.runtimeId ?? null
      ])
    : null
  const entries = useMemo(
    () =>
      withLastShownEntries(settled ? observedEntries : null, scope, lastShownEntriesFor(cacheKey)),
    [settled, observedEntries, scope, cacheKey]
  )
  useLayoutEffect(() => {
    if (scope !== null) {
      rememberLastShownEntries(cacheKey, entries, scope)
    }
  }, [scope, entries, cacheKey])
  return { entries, agentOrder, settled }
}
