import { projectNewTabAgent } from './project-new-tab-agent'
import { acquireAgentLaunchChoices } from '../inventory/host-chat-program-acquisition'
import { agentTabActionId } from '../../../../../../shared/keybindings/definitions'
import type {
  AgentTabActionId,
  KeybindingOverrides
} from '../../../../../../shared/keybindings/types'
import { ALL_TUI_AGENTS } from '../../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  normalizeDisabledTuiAgents,
  pickTuiAgent
} from '../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AppState } from '@/store/types'
import { loadDetectedAgentsForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import {
  type AgentLaunchRouteStore,
  type ProspectiveWorkspace,
  worktreeLaunchWorkspace
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { chatProgramInstalled } from '../../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import {
  agentChoiceMayOpenAsChat,
  readAgentLaunchChoice
} from '@/lib/agent-session/launch/inventory/host-chat-program'
import {
  ensureAgentLaunchPreferences,
  readAgentLaunchPreferencesForWorktree
} from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'

export type BoundAgentTabAction = {
  agent: TuiAgent
  actionId: AgentTabActionId
}

/** Offer user-bound per-agent chords only for enabled agents; these actions have no default bindings, and disabled agents leave old bindings inert. */
export function listBoundAgentTabActions(
  keybindings: KeybindingOverrides | undefined,
  disabledTuiAgents: readonly TuiAgent[] | null | undefined
): BoundAgentTabAction[] {
  if (!keybindings) {
    return []
  }
  const disabled = new Set(normalizeDisabledTuiAgents(disabledTuiAgents))
  const bound: BoundAgentTabAction[] = []
  for (const agent of ALL_TUI_AGENTS) {
    if (disabled.has(agent)) {
      continue
    }
    const actionId = agentTabActionId(agent)
    if ((keybindings[actionId] ?? []).length > 0) {
      bound.push({ agent, actionId })
    }
  }
  return bound
}

/** Use the enabled/detected or chat-capable default, then auto-pick; blank applies only to workspace creation, so explicit agent chords still launch. */
export function resolveDefaultAgentForNewTab(args: {
  projectAgent?: TuiAgent | null
  defaultTuiAgent: TuiAgent | 'blank' | null | undefined
  detectedAgentIds: readonly TuiAgent[] | null | undefined
  disabledTuiAgents: readonly TuiAgent[] | null | undefined
  chatIn?: { store: AgentLaunchRouteStore; worktreeId: string }
}) {
  const { chatIn, projectAgent } = args
  const workspaceArgs = {
    ...args,
    chatIn: chatIn && { store: chatIn.store, workspace: worktreeLaunchWorkspace(chatIn.worktreeId) }
  }
  if (projectAgent && !args.disabledTuiAgents?.includes(projectAgent)) {
    if (args.detectedAgentIds?.includes(projectAgent)) {
      return { agent: projectAgent, preferred: projectAgent }
    }
    if (workspaceArgs.chatIn) {
      const { store, workspace } = workspaceArgs.chatIn
      const choice = readAgentLaunchChoice(
        store,
        projectAgent,
        workspace,
        args.detectedAgentIds ?? null
      )
      if (choice.chatEligibility === 'opens' && chatProgramInstalled(choice.program)) {
        return { agent: projectAgent, preferred: projectAgent }
      }
    }
  }
  const preferred = args.defaultTuiAgent === 'blank' ? null : args.defaultTuiAgent
  return {
    agent: resolveDefaultAgentForWorkspace({ ...workspaceArgs, defaultTuiAgent: preferred }),
    preferred
  }
}

/** Workspace creation honors blank; a usable preferred chat need not have a detected CLI. */
export function resolveDefaultAgentForWorkspace(args: {
  defaultTuiAgent: TuiAgent | 'blank' | null | undefined
  detectedAgentIds: readonly TuiAgent[] | null | undefined
  disabledTuiAgents: readonly TuiAgent[] | null | undefined
  chatIn?: { store: AgentLaunchRouteStore; workspace: ProspectiveWorkspace }
}): TuiAgent | null {
  const { chatIn } = args
  const chosenUsable = (agent: TuiAgent): boolean =>
    !!chatIn &&
    agentChoiceMayOpenAsChat(chatIn.store, agent, chatIn.workspace, args.detectedAgentIds ?? null)
  return pickTuiAgent(
    args.defaultTuiAgent,
    args.detectedAgentIds ?? [],
    args.disabledTuiAgents,
    chosenUsable
  )
}

export async function resolveDefaultAgentForWorktreeNewTab(
  getState: () => AppState,
  worktreeId: string
): Promise<TuiAgent | null> {
  const workspace = worktreeLaunchWorkspace(worktreeId)
  const [{ detected: detectedAgentIds }, preferences] = await Promise.all([
    acquireAgentLaunchChoices(
      workspace,
      () => loadDetectedAgentsForWorktree(getState(), worktreeId),
      undefined,
      false,
      getState
    ),
    ensureAgentLaunchPreferences(getState(), workspace).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return readAgentLaunchPreferencesForWorktree(getState(), worktreeId)
      }
      throw error
    })
  ])
  return resolveDefaultAgentForNewTab({
    projectAgent: projectNewTabAgent(getState(), worktreeId),
    ...preferences,
    detectedAgentIds,
    chatIn: { store: getState(), worktreeId }
  }).agent
}

/** Workspace completion honors Blank and resolves against the captured workspace copy. */
export async function resolveDefaultAgentForWorktree(
  getState: () => AppState,
  worktreeId: string
): Promise<TuiAgent | null> {
  const workspace = worktreeLaunchWorkspace(worktreeId)
  const [{ detected: detectedAgentIds }, preferences] = await Promise.all([
    acquireAgentLaunchChoices(
      workspace,
      () => loadDetectedAgentsForWorktree(getState(), worktreeId),
      undefined,
      false,
      getState
    ),
    ensureAgentLaunchPreferences(getState(), workspace)
  ])
  return resolveDefaultAgentForWorkspace({
    ...preferences,
    detectedAgentIds,
    chatIn: { store: getState(), workspace }
  })
}
