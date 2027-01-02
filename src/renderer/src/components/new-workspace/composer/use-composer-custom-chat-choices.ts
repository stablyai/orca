import { useMemo } from 'react'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { listAgentMenuRows } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import type {
  AgentPickerDraft,
  AgentPickerModel
} from '#shared/agent-launch/picker/agent-launch-picker'
import {
  customChatChoice,
  useCustomChatModels
} from '@/components/agent/picker-catalog/custom-chat-picker'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import type { AgentComboboxSurfaceRows } from '@/components/agent/agent-combobox-surface-items'

const NO_CHOICES: AgentPickerChoice[] = []

/** Ready custom ACP chat agents as picker choices, with their host model lists. */
export function useComposerCustomChatChoices({
  agentSurfaceRows,
  quickAgent,
  agentPickerDraft,
  onQuickAgentChange
}: {
  agentSurfaceRows?: AgentComboboxSurfaceRows
  quickAgent: string | null
  agentPickerDraft?: AgentPickerDraft
  onQuickAgentChange: (
    agent: string | null,
    surface?: AgentComboboxSurfaceRows['surface'],
    draft?: AgentPickerDraft
  ) => void
}): AgentPickerChoice[] {
  const model = agentSurfaceRows?.model
  const pickerContext = model?.state === 'settled' ? model.pickerContext : undefined
  const executionHostId = pickerContext?.executionHostId
  const customRows =
    model?.state === 'settled'
      ? listAgentMenuRows(model.rows).flatMap((row) =>
          row.kind === 'chat' && row.custom === true && !row.setup ? [row] : []
        )
      : []
  // The menu model is rebuilt on every render; text keys keep the memoized picker from rendering too.
  const agentsKey = customRows.map((row) => row.agent).join('\n')
  const labelsKey = customRows.map((row) => row.displayName ?? getAgentLabel(row.agent)).join('\n')
  const customAgents = useMemo(() => (agentsKey ? agentsKey.split('\n') : []), [agentsKey])
  const customModels = useCustomChatModels(
    {
      executionHostId,
      active: customAgents.length > 0,
      savedOnly: true
    },
    customAgents,
    quickAgent && customAgents.includes(quickAgent) ? quickAgent : undefined
  )
  return useMemo(() => {
    if (customAgents.length === 0) {
      return NO_CHOICES
    }
    const labels = labelsKey.split('\n')
    return customAgents.map((agent, index): AgentPickerChoice => {
      const selected = quickAgent === agent
      const selectedDraft =
        selected && agentPickerDraft?.agent === agent ? agentPickerDraft : undefined
      const modelId = selectedDraft?.choices.model
      const effort = selectedDraft?.choices.options?.effort
      const pick = (picked?: AgentPickerModel, pickedEffort?: string): void => {
        const draft: AgentPickerDraft = {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: custom chat drafts only name the agent; launch inputs are built by customAgentLaunchInputs.
          agent: agent as AgentPickerDraft['agent'],
          surface: 'chat',
          choices: {
            ...(picked ? { model: picked.id } : {}),
            ...(picked && pickedEffort ? { options: { effort: pickedEffort } } : {})
          }
        }
        onQuickAgentChange(agent, 'chat', draft)
      }
      return customChatChoice({
        agent,
        label: labels[index],
        executionHostId,
        checked: selected,
        catalog: customModels.get(agent),
        model: modelId,
        effort,
        onSelect: () => pick(),
        onPick: (picked, level) => pick(picked, level)
      })
    })
  }, [
    customAgents,
    labelsKey,
    executionHostId,
    customModels,
    quickAgent,
    agentPickerDraft,
    onQuickAgentChange
  ])
}
