import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useMemo, useState } from 'react'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  useMobileAgentSurfaceChoice,
  type NewTabAgentSurfaceChoice
} from '../../../session/agent-launch/use-mobile-agent-surface-choice'
import { isMobileTuiAgentEnabled } from '../../../agents/mobile-tui-agents'
import {
  NEW_WORKTREE_BLANK_AGENT,
  resolveNewWorktreeAgentSelection,
  type NewWorktreeAgentOption,
  type NewWorktreeRuntimeSettings
} from './new-worktree-agent-selection'
import { MOBILE_AGENT_CATALOG as NEW_WORKTREE_AGENT_OPTIONS } from '../../../agents/mobile-agent-catalog'

export function useNewWorkspaceAgentSelection(args: {
  visible: boolean
  /** The form host's client when that host runs structured chats. */
  chatClient: RpcClient | null
  /** Keeps the picked project once the user picks Chat or CLI, as the form's other controls do. */
  lockWith: (onSelect: NewTabAgentSurfaceChoice['onSelect']) => NewTabAgentSurfaceChoice['onSelect']
  runtimeSettings: NewWorktreeRuntimeSettings | null
  detectedAgentIds: Set<string> | null
}): {
  selectedAgent: NewWorktreeAgentOption
  surfaceChoice: NewTabAgentSurfaceChoice | null
  /** Sent with the create's agent.launch, as New tab sends it. */
  nativeChatDefault: boolean | undefined
  setSelectedAgent: (agent: NewWorktreeAgentOption) => void
  setAgentOverridden: (overridden: boolean) => void
  pickerAgentOptions: NewWorktreeAgentOption[]
} {
  const t = useMobileTranslation()
  const [selectedAgentState, setSelectedAgent] = useState<NewWorktreeAgentOption>(
    NEW_WORKTREE_AGENT_OPTIONS[0]!
  )
  const [agentOverriddenState, setAgentOverridden] = useState(false)
  const resolution = resolveNewWorktreeAgentSelection({
    visible: args.visible,
    selectedAgent: selectedAgentState,
    agentOverridden: agentOverriddenState,
    runtimeSettings: args.runtimeSettings,
    detectedAgentIds: args.detectedAgentIds
  })
  if (
    selectedAgentState.id !== resolution.selectedAgent.id ||
    agentOverriddenState !== resolution.agentOverridden
  ) {
    setSelectedAgent(resolution.selectedAgent)
    setAgentOverridden(resolution.agentOverridden)
  }
  const visibleAgentOptions = NEW_WORKTREE_AGENT_OPTIONS.filter(
    (agent: NewWorktreeAgentOption) =>
      agent.id !== '__blank__' &&
      (args.detectedAgentIds === null || args.detectedAgentIds.has(agent.id)) &&
      isMobileTuiAgentEnabled(agent.id, args.runtimeSettings?.disabledTuiAgents)
  )
  const agentId = resolution.selectedAgent.id
  const surfaceAgents = useMemo(() => (agentId === '__blank__' ? [] : [agentId]), [agentId])
  const { surfaces, surfaceChoice } = useMobileAgentSurfaceChoice({
    client: args.chatClient,
    connected: args.chatClient !== null,
    structuredHost: args.chatClient !== null,
    hostSettings: args.runtimeSettings,
    agents: surfaceAgents,
    open: args.visible,
    prefetch: false,
    // Why: the switch could show Chat for an agent the host turns out not to run as a chat.
    requireListedChatAgents: true
  })
  const blankAgent = {
    ...NEW_WORKTREE_BLANK_AGENT,
    label: t('components.newWorktreeAgentSelection.blankTerminal', 'Blank terminal')
  }
  return {
    selectedAgent:
      resolution.selectedAgent.id === '__blank__' ? blankAgent : resolution.selectedAgent,
    surfaceChoice: surfaceChoice && {
      ...surfaceChoice,
      onSelect: args.lockWith(surfaceChoice.onSelect)
    },
    nativeChatDefault:
      agentId === '__blank__' ? undefined : surfaces?.nativeChatDefaultFor(agentId),
    setSelectedAgent,
    setAgentOverridden,
    pickerAgentOptions: [...visibleAgentOptions, blankAgent]
  }
}
