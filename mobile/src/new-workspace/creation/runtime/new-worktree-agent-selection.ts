import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import type { TuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent'
import type { JiraIssueKeyCasing } from '../../../../../src/shared/ui-chrome/ui-chrome-types'
import { MOBILE_AGENT_CATALOG } from '../../../agents/mobile-agent-catalog'
import {
  normalizeWorkspaceAgent,
  pickWorkspaceAgent,
  resolveWorkspaceAgentSelection
} from '../workspace-agent-selection'

export type NewWorktreeRuntimeSettings = {
  defaultTuiAgent?: TuiAgent | 'blank' | null
  defaultWorktreeHostId?: ExecutionHostId | null
  disabledTuiAgents?: TuiAgent[]
  /** Where the desktop's + starts a chat; absent on older hosts, which start a new workspace. */
  newChatsStartIn?: 'last' | 'new'
  /** Absent on older hosts, which name Jira workspaces in lowercase. */
  jiraIssueKeyCasing?: JiraIssueKeyCasing
}

export type NewWorktreeAgentOption = {
  id: TuiAgent | '__blank__'
  label: string
  faviconDomain?: string
}

const NEW_WORKTREE_AGENT_OPTIONS: NewWorktreeAgentOption[] = MOBILE_AGENT_CATALOG

// useNewWorkspaceAgentSelection names it in the UI language.
export const NEW_WORKTREE_BLANK_AGENT: NewWorktreeAgentOption = { id: '__blank__', label: '' }

export function newWorktreeAgentOptionFor(id: string | null | undefined): NewWorktreeAgentOption {
  if (id === 'blank' || id === '__blank__') {
    return NEW_WORKTREE_BLANK_AGENT
  }
  return NEW_WORKTREE_AGENT_OPTIONS.find((agent) => agent.id === id) ?? NEW_WORKTREE_BLANK_AGENT
}

export function pickPreferredNewWorktreeAgent(
  settings: NewWorktreeRuntimeSettings | null,
  detectedAgentIds: Set<string> | null
): NewWorktreeAgentOption {
  return newWorktreeAgentOptionFor(
    pickWorkspaceAgent(
      {
        defaultTuiAgent: settings?.defaultTuiAgent,
        disabledTuiAgents: settings?.disabledTuiAgents
      },
      detectedAgentIds
    )
  )
}

export function resolveNewWorktreeAgentSelection({
  visible,
  selectedAgent,
  agentOverridden,
  runtimeSettings,
  detectedAgentIds
}: {
  visible: boolean
  selectedAgent: NewWorktreeAgentOption
  agentOverridden: boolean
  runtimeSettings: NewWorktreeRuntimeSettings | null
  detectedAgentIds: Set<string> | null
}): { selectedAgent: NewWorktreeAgentOption; agentOverridden: boolean } {
  const agent = normalizeWorkspaceAgent(selectedAgent.id)
  const resolved = resolveWorkspaceAgentSelection({
    selectionActive: visible,
    settings: {
      defaultTuiAgent: runtimeSettings?.defaultTuiAgent,
      disabledTuiAgents: runtimeSettings?.disabledTuiAgents
    },
    detectedAgentIds,
    agent,
    overridden: agentOverridden
  })
  return {
    selectedAgent:
      resolved.agent === agent ? selectedAgent : newWorktreeAgentOptionFor(resolved.agent),
    agentOverridden: resolved.overridden
  }
}
