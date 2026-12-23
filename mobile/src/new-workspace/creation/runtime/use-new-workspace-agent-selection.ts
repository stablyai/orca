import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useState } from 'react'
import { isMobileTuiAgentEnabled } from '../../../agents/mobile-tui-agents'
import {
  NEW_WORKTREE_BLANK_AGENT,
  resolveNewWorktreeAgentSelection,
  type NewWorktreeAgentOption,
  type NewWorktreeRuntimeSettings
} from './new-worktree-agent-selection'
import { MOBILE_AGENT_CATALOG as NEW_WORKTREE_AGENT_OPTIONS } from '../../../agents/mobile-agent-catalog'
import type { WorkspaceAgentDetection } from './use-new-workspace-execution-target'
import { collapseDuplicateOpenCodeAgents } from '../../../../../src/shared/agent-launch/picker/opencode-duplicate-picker'
import { isTuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent-config'

const UNVERIFIED_AGENTS = new Set<string>()

export type WorkspaceAgentPicker = {
  options: NewWorktreeAgentOption[]
  selectedId: string
  notice?: string
  retry?: () => void
}

export function useNewWorkspaceAgentSelection(args: {
  visible: boolean
  runtimeSettings: NewWorktreeRuntimeSettings | null
  detection: WorkspaceAgentDetection
}): {
  selectedAgent: NewWorktreeAgentOption
  setSelectedAgent: (agent: NewWorktreeAgentOption) => void
  setAgentOverridden: (overridden: boolean) => void
  selectAgent: (agent: NewWorktreeAgentOption) => void
  picker: WorkspaceAgentPicker
  canCreateWithAgent: boolean
  /** Shown on the form's Agent row while no agent can be chosen yet. */
  formNotice?: string
} {
  const t = useMobileTranslation()
  const { ids, failed, unconfirmed, retry, openCodeDuplicate } = args.detection
  const [selectedAgentState, setSelectedAgent] =
    useState<NewWorktreeAgentOption>(NEW_WORKTREE_BLANK_AGENT)
  const [agentOverriddenState, setAgentOverridden] = useState(false)
  const resolution = resolveNewWorktreeAgentSelection({
    visible: args.visible,
    selectedAgent: selectedAgentState,
    agentOverridden: agentOverriddenState,
    runtimeSettings: args.runtimeSettings,
    // An explicit pick outlives a pending check; only the automatic pick waits for the answer.
    detectedAgentIds: ids ?? (agentOverriddenState ? null : UNVERIFIED_AGENTS)
  })
  if (
    selectedAgentState.id !== resolution.selectedAgent.id ||
    agentOverriddenState !== resolution.agentOverridden
  ) {
    setSelectedAgent(resolution.selectedAgent)
    setAgentOverridden(resolution.agentOverridden)
  }
  const preferredOpenCode =
    resolution.selectedAgent.id !== '__blank__'
      ? resolution.selectedAgent.id
      : args.runtimeSettings?.defaultTuiAgent
  const pickerIds =
    ids &&
    new Set(
      collapseDuplicateOpenCodeAgents(
        [...ids]
          .filter(isTuiAgent)
          .filter((id) => isMobileTuiAgentEnabled(id, args.runtimeSettings?.disabledTuiAgents)),
        openCodeDuplicate,
        preferredOpenCode
      )
    )
  const visibleAgentOptions = NEW_WORKTREE_AGENT_OPTIONS.filter(
    (agent: NewWorktreeAgentOption) =>
      agent.id !== '__blank__' &&
      pickerIds?.has(agent.id) === true &&
      isMobileTuiAgentEnabled(agent.id, args.runtimeSettings?.disabledTuiAgents)
  )
  const blankAgent = {
    ...NEW_WORKTREE_BLANK_AGENT,
    label: t('components.newWorktreeAgentSelection.blankTerminal', 'Blank terminal')
  }
  // After a failed check only Blank terminal can start: a kept pick isn't confirmed on this target.
  const pickedAgentUsable =
    resolution.agentOverridden &&
    (!unconfirmed || resolution.selectedAgent.id === NEW_WORKTREE_BLANK_AGENT.id)
  const canCreateWithAgent =
    ids !== null ||
    pickedAgentUsable ||
    (!resolution.agentOverridden && args.runtimeSettings?.defaultTuiAgent === 'blank')
  const notice = failed
    ? t('components.newWorktreeModal.agentDetectionFailed', 'Couldn’t check installed agents')
    : ids === null
      ? t('components.newWorktreeModal.agentDetectionPending', 'Checking installed agents…')
      : undefined
  return {
    selectedAgent:
      resolution.selectedAgent.id === '__blank__' ? blankAgent : resolution.selectedAgent,
    setSelectedAgent,
    setAgentOverridden,
    selectAgent: (agent) => {
      setSelectedAgent(agent)
      setAgentOverridden(true)
    },
    picker: {
      options: [...visibleAgentOptions, blankAgent],
      selectedId: canCreateWithAgent ? resolution.selectedAgent.id : '',
      notice,
      retry: failed ? retry : undefined
    },
    canCreateWithAgent,
    formNotice: canCreateWithAgent ? undefined : notice
  }
}
