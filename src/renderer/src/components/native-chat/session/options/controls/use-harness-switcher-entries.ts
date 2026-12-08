import { useMemo } from 'react'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useAgentMenuObservation } from '../../../../agent/launch-menu/use-new-tab-agent-menu-rows'
import { useAgentLaunchPickerInventory } from '../../../../agent/use-agent-launch-picker-inventory'
import { agentMenuRowSupportsChat } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

export type HarnessSwitchSource = Pick<
  NativeChatHarnessSwitchControl,
  'worktreeId' | 'target' | 'activeAgent' | 'selectedAgent' | 'switchBlockedEnvironmentId'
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
  const blocked = Boolean(harnessSwitch.switchBlockedEnvironmentId)
  // Terminal-only agents (and locked-out agents when blocked) are dropped before inventory so they start no catalog reads.
  const chatModel = useMemo(
    () =>
      observation.model.state === 'settled'
        ? {
            ...observation.model,
            rows: observation.model.rows.filter((row) =>
              blocked
                ? row.agent === harnessSwitch.activeAgent
                : agentMenuRowSupportsChat(row) ||
                  row.agent === harnessSwitch.selectedAgent ||
                  row.agent === harnessSwitch.activeAgent
            )
          }
        : observation.model,
    [blocked, observation.model, harnessSwitch.activeAgent, harnessSwitch.selectedAgent]
  )
  const entries = useAgentLaunchPickerInventory(
    harnessSwitch.worktreeId,
    chatModel,
    true,
    paneAgent
  )
  return useMemo(() => {
    if (!blocked || observation.model.state !== 'settled') {
      return entries
    }
    const seen = new Set<string>(entries.map((entry) => entry.agent))
    seen.add(harnessSwitch.activeAgent)
    const stubs: AgentPickerEntry[] = []
    for (const row of observation.model.rows) {
      if (!agentMenuRowSupportsChat(row) || seen.has(row.agent)) {
        continue
      }
      seen.add(row.agent)
      stubs.push({
        agent: row.agent,
        label: structuredAgentLabel(row.agent),
        rows: [],
        surfaces: ['chat'],
        defaultSurface: 'chat',
        terminal: {},
        structured: {},
        catalog: { origin: 'unknown' },
        catalogRead: 'settled'
      })
    }
    return stubs.length > 0 ? [...entries, ...stubs] : entries
  }, [blocked, entries, harnessSwitch.activeAgent, observation.model])
}
