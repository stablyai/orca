import { useMemo } from 'react'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useAgentMenuObservation } from '../../../../agent/launch-menu/use-new-tab-agent-menu-rows'
import type { AgentMenuRowsTarget } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import { useAgentLaunchPickerInventory } from '../../../../agent/use-agent-launch-picker-inventory'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { listAgentMenuRows } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import {
  agentMenuRowSupportsChat,
  type NewTabAgentMenuRow
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../../shared/workspace/identity/floating-workspace-id'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

export type HarnessChatRow = Extract<NewTabAgentMenuRow, { kind: 'chat' }>

export type HarnessSwitchSource = Pick<
  NativeChatHarnessSwitchControl,
  'worktreeId' | 'target' | 'activeAgent' | 'selectedAgent' | 'unavailable'
>

/** Resolve detection and menu scope from the chat's authoritative host so remote chats never read local catalogs. */
function resolveHarnessSwitcherScope(
  worktreeId: string | undefined,
  remoteEnvId: string | null,
  worktreeTarget: ReturnType<typeof useAgentDetectionTargetForWorktree>
): {
  menuTarget: string | AgentMenuRowsTarget | null
  detectionTarget: ReturnType<typeof useAgentDetectionTargetForWorktree>
  inventoryWorktreeId: string | undefined
} {
  const concreteWorktreeId =
    worktreeId && worktreeId !== FLOATING_TERMINAL_WORKTREE_ID ? worktreeId : null
  if (remoteEnvId !== null) {
    const ownsWorktree =
      concreteWorktreeId !== null &&
      worktreeTarget?.kind === 'runtime' &&
      worktreeTarget.environmentId === remoteEnvId
    return {
      menuTarget: ownsWorktree
        ? concreteWorktreeId
        : { workspace: { kind: 'floating', runtimeEnvironmentId: remoteEnvId } },
      detectionTarget: ownsWorktree
        ? worktreeTarget
        : {
            kind: 'runtime',
            environmentId: remoteEnvId,
            ...(concreteWorktreeId ? { worktreeId: concreteWorktreeId } : {})
          },
      inventoryWorktreeId: ownsWorktree ? concreteWorktreeId : undefined
    }
  }
  return {
    menuTarget: worktreeId ?? null,
    detectionTarget: worktreeTarget ?? (worktreeId ? undefined : { kind: 'local' }),
    inventoryWorktreeId: worktreeId
  }
}

/** The switcher's agents and their models, read as the launch picker reads them. */
export function useHarnessSwitcherEntries(
  harnessSwitch: HarnessSwitchSource,
  paneAgent: AgentPickerEntry['agent'] | undefined
): { entries: AgentPickerEntry[]; customChats: HarnessChatRow[]; loadingAgents: number } {
  const remoteEnvId =
    harnessSwitch.target?.kind === 'environment' ? harnessSwitch.target.environmentId : null
  const worktreeTarget = useAgentDetectionTargetForWorktree(harnessSwitch.worktreeId ?? null)
  const { menuTarget, detectionTarget, inventoryWorktreeId } = useMemo(
    () => resolveHarnessSwitcherScope(harnessSwitch.worktreeId, remoteEnvId, worktreeTarget),
    [harnessSwitch.worktreeId, remoteEnvId, worktreeTarget]
  )
  const observation = useAgentMenuObservation(menuTarget, true, detectionTarget)
  const blocked = Boolean(harnessSwitch.unavailable)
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
  // Custom chats have no built-in model catalog. Keep their host rows for direct picks.
  const customChats = useMemo(
    () =>
      !blocked && chatModel.state === 'settled'
        ? listAgentMenuRows(chatModel.rows).filter(
            (row): row is HarnessChatRow => row.kind === 'chat' && row.custom === true && !row.setup
          )
        : [],
    [blocked, chatModel]
  )
  const entries = useAgentLaunchPickerInventory(inventoryWorktreeId, chatModel, true, paneAgent)
  const listed = useMemo(() => {
    if (!blocked || observation.model.state !== 'settled') {
      return entries
    }
    const seen = new Set<string>(entries.map((entry) => entry.agent))
    seen.add(harnessSwitch.activeAgent)
    const stubs: AgentPickerEntry[] = []
    for (const row of observation.model.rows) {
      if (!agentMenuRowSupportsChat(row) || seen.has(row.agent) || !isTuiAgent(row.agent)) {
        continue
      }
      seen.add(row.agent)
      stubs.push({
        agent: row.agent,
        label: structuredAgentLabel(row.agent),
        rows: [row],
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
  return {
    entries: listed,
    customChats,
    loadingAgents: observation.model.state === 'loading' ? observation.model.placeholderCount : 0
  }
}
